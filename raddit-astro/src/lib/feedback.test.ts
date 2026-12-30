import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "./db";
import { saveFeedback } from "./feedback";
import { readJson, sameOrigin } from "./postJson";

const NOW = Date.UTC(2026, 11, 30, 6, 0, 0) / 1000;
beforeEach(() => { process.env.RADDIT_DB_PATH = ":memory:"; closeDb(); });
afterEach(() => { closeDb(); delete process.env.RADDIT_DB_PATH; });

const req = (ip = "203.0.113.7", ua = "Mozilla/5.0 (iPhone) Mobile") =>
  ({ headers: new Headers({ "user-agent": ua, "x-forwarded-for": ip }), clientAddress: "127.0.0.1" });
const body = (o: Record<string, unknown> = {}) => ({ kind: "bug", message: "chart is blank", ...o });
const rows = () => getDb()!.prepare("SELECT * FROM feedback ORDER BY id").all() as Array<Record<string, unknown>>;
const save = (o = {}, r = req(), now = NOW) => saveFeedback(getDb()!, body(o), r, now);

describe("saveFeedback", () => {
  it("저장한다 — IP 원문은 남기지 않는다", () => {
    expect(save({ email: " a@b.co ", screen: "detail:NVDA", lang: "en" })).toBe("ok");
    expect(rows()[0]).toMatchObject({ kind: "bug", message: "chart is blank", email: "a@b.co", screen: "detail:NVDA", lang: "en", device: "mobile", day: "2026-12-30" });
    expect(JSON.stringify(rows())).not.toContain("203.0.113.7");
  });
  it.each([
    ["모르는 종류", { kind: "spam" }, "bad_kind"],
    ["빈 글", { message: "  \n " }, "bad_message"],
    ["501자", { message: "a".repeat(501) }, "bad_message"],
    ["글이 문자열이 아님", { message: { a: 1 } }, "bad_message"],
    ["깨진 이메일", { email: "nope" }, "bad_email"],
  ])("%s 는 거절", (_n, o, want) => { expect(save(o)).toBe(want); expect(rows()).toHaveLength(0); });
  it("허니팟이 차 있으면 성공한 척하고 버린다", () => { expect(save({ website: "x" })).toBe("ok"); expect(rows()).toHaveLength(0); });
  it("제어 문자를 지우고 줄바꿈·이모지는 남긴다", () => {
    save({ message: "한 줄\x1b[2J\r\n둘째 👨‍👩‍👧\u202e", screen: "<script>" });
    expect(rows()[0]).toMatchObject({ message: "한 줄[2J\n둘째 👨‍👩‍👧", screen: null });
  });
  it("같은 IP 는 10분 3건 — UA 를 바꿔도 같다. 다른 IP·10분 뒤는 받는다", () => {
    for (let i = 0; i < 3; i++) expect(save({}, req("203.0.113.7", `UA${i}`))).toBe("ok");
    expect(save({}, req("203.0.113.7", "other"))).toBe("rate_limited");
    expect(save({}, req("198.51.100.1"))).toBe("ok");
    expect(save({}, req(), NOW + 601)).toBe("ok");
  });
  it("한 IP 하루 10건", () => {
    for (let i = 0; i < 10; i++) expect(save({}, req(), NOW + i * 400)).toBe("ok");
    expect(save({}, req(), NOW + 9000)).toBe("rate_limited");
  });
  it("날이 바뀌면 지난 IP 해시를 지운다", () => {
    save(); save({}, req(), NOW + 86_400);
    expect(rows().map(r => r.ip_hash === null)).toEqual([true, false]);
  });
});

describe("sameOrigin · readJson", () => {
  const h = (origin?: string) => new Headers({ host: "raddit.example", ...(origin ? { origin } : {}) });
  it("자기 화면만", () => {
    expect(sameOrigin(h("https://raddit.example"))).toBe(true);
    expect(sameOrigin(h("https://evil.example"))).toBe(false);
    expect(sameOrigin(h("null"))).toBe(false);
    expect(sameOrigin(h())).toBe(false);
  });
  const post = (b: string, type = "application/json") => new Request("http://x/", { method: "POST", body: b, headers: { "content-type": type } });
  it("크기·형식을 지킨 객체만", async () => {
    expect(await readJson(post('{"a":1}'), 100)).toEqual({ a: 1 });
    expect(await readJson(post(JSON.stringify({ a: "x".repeat(200) })), 100)).toBeNull();
    expect(await readJson(post("[1]"), 100)).toBeNull();
    expect(await readJson(post("{"), 100)).toBeNull();
    expect(await readJson(post('{"a":1}', "text/plain"), 100)).toBeNull();
  });
});
