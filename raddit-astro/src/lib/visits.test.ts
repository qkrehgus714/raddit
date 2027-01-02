import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { closeDb, getDb } from "./db";
import { DatabaseSync } from "node:sqlite";
import { saveFeedback } from "./feedback";
import { clientIp, deviceOf, ipBlock, isBot, refHost, resetEventLimit, trackEvent, trackVisit, utmSource, type VisitInput } from "./visits";

/**
 * 방문 집계 (#item59) — 쿠키·외부 서비스·개인정보 없이 자체 DB 에 센다.
 * IP 는 저장하지 않고 "그날의 소금 + IP + UA" 해시만 남기며, 소금은 날이 바뀌면 지운다.
 */

const DAY = 86_400;
const NOW = Date.UTC(2026, 11, 10, 6, 0, 0) / 1000; // 2026-12-10 06:00 UTC
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";

beforeEach(() => { process.env.RADDIT_DB_PATH = ":memory:"; closeDb(); });
afterEach(() => { closeDb(); delete process.env.RADDIT_DB_PATH; });

function input(o: { url?: string; ip?: string; ua?: string; referer?: string; status?: number; type?: string; method?: string; headers?: Record<string, string> } = {}): VisitInput {
  const headers = new Headers({ "user-agent": o.ua ?? CHROME, "x-forwarded-for": o.ip ?? "203.0.113.7", ...o.headers });
  if (o.referer) headers.set("referer", o.referer);
  return {
    method: o.method ?? "GET",
    url: new URL(o.url ?? "https://raddit.example/"),
    headers,
    status: o.status ?? 200,
    contentType: o.type ?? "text/html; charset=utf-8",
    clientAddress: "127.0.0.1",
  };
}

const rows = () => getDb()!.prepare("SELECT * FROM page_view ORDER BY id").all() as Array<Record<string, unknown>>;

describe("utmSource", () => {
  it("소문자로 정리한다", () => {
    expect(utmSource(new URL("https://x/?utm_source=Reddit_SideProject"))).toBe("reddit_sideproject");
  });
  it("허용 문자 밖은 버리고 64자로 자른다", () => {
    expect(utmSource(new URL("https://x/?utm_source=hn%3Cscript%3E"))).toBe("hnscript");
    expect(utmSource(new URL(`https://x/?utm_source=${"a".repeat(100)}`))!.length).toBe(64);
  });
  it("없거나 비면 null", () => {
    expect(utmSource(new URL("https://x/"))).toBeNull();
    expect(utmSource(new URL("https://x/?utm_source=%20"))).toBeNull();
  });
});

describe("refHost", () => {
  it("호스트만 남긴다 — 경로·쿼리는 버린다", () => {
    expect(refHost("https://www.reddit.com/r/SideProject/comments/abc?x=1", "raddit.example")).toBe("www.reddit.com");
  });
  it("자기 사이트·깨진 값은 null", () => {
    expect(refHost("https://raddit.example/?t=NVDA", "raddit.example")).toBeNull();
    expect(refHost("not a url", "raddit.example")).toBeNull();
    expect(refHost(null, "raddit.example")).toBeNull();
  });
});

describe("clientIp", () => {
  it("X-Forwarded-For 의 마지막 값 — Caddy 가 붙인 실제 접속 주소", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "1.1.1.1, 203.0.113.7" }), "127.0.0.1")).toBe("203.0.113.7");
  });
  it("헤더가 없으면 소켓 주소", () => {
    expect(clientIp(new Headers(), "127.0.0.1")).toBe("127.0.0.1");
  });
});

describe("isBot", () => {
  it.each(["Googlebot/2.1", "facebookexternalhit/1.1", "Slackbot-LinkExpanding", "curl/8.4.0", "python-requests/2.31", ""])("%s 는 봇", ua => {
    expect(isBot(ua)).toBe(true);
  });
  it("일반 브라우저는 봇이 아니다", () => { expect(isBot(CHROME)).toBe(false); });
});

describe("trackVisit", () => {
  it("HTML 페이지 조회를 한 행으로 남긴다 — IP 는 저장하지 않는다", () => {
    const db = getDb()!;
    expect(trackVisit(db, input({ url: "https://raddit.example/?utm_source=hn&t=1", referer: "https://news.ycombinator.com/item?id=1" }), NOW)).toBe(true);
    const [r] = rows();
    expect(r).toMatchObject({ day: "2026-12-10", path: "/", utm_source: "hn", ref_host: "news.ycombinator.com" });
    expect(String(r!.visitor)).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(rows())).not.toContain("203.0.113.7");
  });

  it.each([
    ["API", { url: "https://raddit.example/api/data" }],
    ["POST", { method: "POST" }],
    ["비 200", { status: 404 }],
    ["HTML 아님", { type: "application/json" }],
    ["봇", { ua: "Googlebot/2.1" }],
    ["프리페치", { headers: { "sec-purpose": "prefetch" } }],
  ] as const)("%s 는 세지 않는다", (_n, o) => {
    expect(trackVisit(getDb()!, input(o), NOW)).toBe(false);
    expect(rows()).toHaveLength(0);
  });

  it("같은 날·같은 사람은 같은 방문자, 다른 사람은 다른 방문자", () => {
    const db = getDb()!;
    trackVisit(db, input(), NOW);
    trackVisit(db, input(), NOW + 60);
    trackVisit(db, input({ ip: "198.51.100.9" }), NOW + 120);
    const v = rows().map(r => r.visitor);
    expect(v[0]).toBe(v[1]);
    expect(v[0]).not.toBe(v[2]);
  });

  it("날이 바뀌면 같은 사람도 다른 해시 — 날짜 간 추적 불가, 지난 소금은 지운다", () => {
    const db = getDb()!;
    trackVisit(db, input(), NOW);
    trackVisit(db, input(), NOW + DAY);
    const v = rows().map(r => r.visitor);
    expect(v[0]).not.toBe(v[1]);
    const salts = db.prepare("SELECT day FROM visit_salt").all() as Array<{ day: string }>;
    expect(salts.map(s => s.day)).toEqual(["2026-12-11"]);
  });

  it("재시작해도 그날 소금은 유지된다 — 순방문자가 두 번 세지지 않게", () => {
    const path = join(mkdtempSync(join(tmpdir(), "raddit-visit-")), "r.db");
    process.env.RADDIT_DB_PATH = path;
    closeDb();
    trackVisit(getDb()!, input(), NOW);
    closeDb();
    trackVisit(getDb()!, input(), NOW + 60);
    const v = rows().map(r => r.visitor);
    expect(v[0]).toBe(v[1]);
  });

  it("DB 오류가 나도 던지지 않는다 — 집계 때문에 페이지가 깨지면 안 된다", () => {
    const db = getDb()!;
    db.exec("DROP TABLE page_view");
    expect(() => trackVisit(db, input(), NOW)).not.toThrow();
  });
});

describe("언어·기기·자기 사이트 리퍼러 (#240)", () => {
  it.each([
    [CHROME, "desktop"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Safari/604.1", "mobile"],
    ["Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131.0 Mobile Safari/537.36", "mobile"],
    ["Mozilla/5.0 (Linux; Android 15; SM-X910) Chrome/131.0 Safari/537.36", "tablet"],
    ["Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) Mobile/15E148", "tablet"],
  ])("%s → %s", (ua, want) => { expect(deviceOf(ua)).toBe(want); });

  it("화면 언어와 기기를 남긴다", () => {
    trackVisit(getDb()!, { ...input(), lang: "ko" }, NOW);
    expect(rows()[0]).toMatchObject({ lang: "ko", device: "desktop" });
  });

  it("프록시 뒤라 url 이 localhost 여도 Host 헤더로 자기 사이트를 알아본다", () => {
    const o = { url: "http://localhost:4322/", headers: { host: "raddit.example" } };
    trackVisit(getDb()!, input({ ...o, referer: "https://raddit.example/?lang=en" }), NOW);
    trackVisit(getDb()!, input({ ...o, referer: "https://www.reddit.com/" }), NOW);
    expect(rows().map(r => r.ref_host)).toEqual([null, "www.reddit.com"]);
  });

  it("칼럼이 없던 기존 DB 에도 붙는다 — 예전 행은 그대로", () => {
    const path = join(mkdtempSync(join(tmpdir(), "raddit-mig-")), "r.db");
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE page_view (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, path TEXT NOT NULL, ref_host TEXT, utm_source TEXT, visitor TEXT NOT NULL)");
    old.exec("INSERT INTO page_view (ts, day, path, visitor) VALUES (1, '2026-12-01', '/', 'x')");
    old.close();
    process.env.RADDIT_DB_PATH = path;
    closeDb();
    expect(trackVisit(getDb()!, input(), NOW)).toBe(true);
    expect(rows().map(r => r.device)).toEqual([null, "desktop"]);
  });
});

describe("ipBlock", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "::ffff:203.0.113.7"],
    ["2001:db8:1:2:aaaa::1", "2001:db8:1:2"],
    ["2001:0db8:1:2:bbbb:0:0:9", "2001:db8:1:2"],
    ["2001:db8::1", "2001:db8:0:0"],
  ])("%s → %s", (ip, want) => { expect(ipBlock(ip)).toBe(want); });
});

describe("trackEvent", () => {
  beforeEach(() => resetEventLimit());
  const ev = (name: unknown, value: unknown, o: Parameters<typeof input>[0] = {}, now = NOW) =>
    trackEvent(getDb()!, { name, value, headers: input(o).headers, clientAddress: "127.0.0.1" }, now);
  const events = () => getDb()!.prepare("SELECT name, value, visitor FROM ui_event ORDER BY id").all() as Array<Record<string, unknown>>;

  it("아는 동작만 남긴다 — 방문자 해시는 조회와 같다", () => {
    expect(ev("ticker_open", "BRK.B")).toBe(true);
    expect(ev("tab", "signals")).toBe(true);
    expect(ev("range", "week")).toBe(true);
    expect(ev("share", "NVDA")).toBe(true);
    trackVisit(getDb()!, input(), NOW);
    expect(events()[0]!.visitor).toBe(rows()[0]!.visitor);
    expect(events()).toHaveLength(4);
  });
  it.each([["login", "x"], ["toString", "x"], ["tab", "evil"], ["ticker_open", "<script>"], ["range", ""], [1, 2], ["tab", null]])("%s=%s 는 버린다", (n, v) => {
    expect(ev(n, v)).toBe(false);
    expect(events()).toHaveLength(0);
  });
  it("봇은 세지 않는다", () => { expect(ev("tab", "rank", { ua: "Googlebot/2.1" })).toBe(false); });
  it("한 사람 1분 60건까지, 다음 1분엔 다시 센다", () => {
    for (let i = 0; i < 60; i++) expect(ev("tab", "rank")).toBe(true);
    expect(ev("tab", "rank", { ua: `${CHROME} x` })).toBe(false);
    expect(ev("tab", "rank", { ip: "198.51.100.9" })).toBe(true);
    expect(ev("tab", "rank", {}, NOW + 60)).toBe(true);
  });
});

describe("scripts/visit-stats.mjs", () => {
  const script = resolve(__dirname, "../../../scripts/visit-stats.mjs");

  function seeded(): string {
    const path = join(mkdtempSync(join(tmpdir(), "raddit-stats-")), "r.db");
    process.env.RADDIT_DB_PATH = path;
    closeDb();
    const db = getDb()!;
    const now = Math.floor(Date.now() / 1000);
    trackVisit(db, input({ url: "https://raddit.example/?utm_source=reddit_sideproject", referer: "https://www.reddit.com/r/SideProject/" }), now);
    trackVisit(db, input({ url: "https://raddit.example/" }), now + 1);
    trackVisit(db, { ...input({ ip: "198.51.100.9", url: "https://raddit.example/?utm_source=hn", referer: "https://news.ycombinator.com/" }), lang: "en" }, now + 2);
    resetEventLimit();
    for (const [name, value] of [["ticker_open", "NVDA"], ["ticker_open", "NVDA"], ["ticker_open", "SNDL"], ["tab", "signals"]])
      trackEvent(db, { name, value, headers: input().headers, clientAddress: "" }, now);
    saveFeedback(db, { kind: "confusing", message: "what is ×3?", email: "a@b.co", screen: "signals", lang: "en" }, { headers: input().headers, clientAddress: "" }, now);
    closeDb();
    return path;
  }

  it("일별 조회수·순방문자와 출처·UTM·페이지 상위를 출력한다", () => {
    const out = execFileSync(process.execPath, [script, seeded(), "--days", "7"], { encoding: "utf8" });
    expect(out).toMatch(/\d{4}-\d{2}-\d{2}\s+3\s+2/);       // 조회 3 · 순방문자 2
    expect(out).toMatch(/reddit_sideproject\s+1\s+1/);
    expect(out).toMatch(/hn\s+1\s+1/);
    expect(out).toMatch(/www\.reddit\.com\s+1/);
    expect(out).toMatch(/\/\s+3\s+2/);
  });

  it("서버에 배포하지 않고 표준입력으로도 돈다 (집계 파일 + main 호출)", () => {
    const out = execFileSync(process.execPath, ["--input-type=module", "-", seeded()], {
      encoding: "utf8", input: `${readFileSync(resolve(__dirname, "visitStats.mjs"), "utf8")}\nawait main(process.argv.slice(2));`,
    });
    expect(out).toMatch(/news\.ycombinator\.com\s+1/);
  });

  it("--json 은 기계가 읽을 형태", () => {
    const out = JSON.parse(execFileSync(process.execPath, [script, seeded(), "--json"], { encoding: "utf8" }));
    expect(out.daily[0]).toMatchObject({ views: 3, visitors: 2 });
    expect(out.utm.map((u: { source: string }) => u.source).sort()).toEqual(["(none)", "hn", "reddit_sideproject"]);
  });

  it("언어·기기·많이 연 종목·동작·최근 의견을 보인다 (#240)", () => {
    const path = seeded();
    const out = JSON.parse(execFileSync(process.execPath, [script, path, "--json"], { encoding: "utf8" }));
    expect(out.langs).toEqual(expect.arrayContaining([{ lang: "en", views: 1, visitors: 1 }]));
    expect(out.devices).toEqual([{ device: "desktop", views: 3, visitors: 2 }]);
    expect(out.tickers[0]).toEqual({ ticker: "NVDA", views: 2, visitors: 1 });
    expect(out.actions).toEqual(expect.arrayContaining([{ action: "tab signals", views: 1, visitors: 1 }]));
    expect(out.feedback[0]).toMatchObject({ kind: "confusing", message: "what is ×3?", email: "a@b.co" });
    expect(execFileSync(process.execPath, [script, path], { encoding: "utf8" })).toContain("what is ×3?");
  });

  it("아직 새 표·칼럼이 없는 DB(배포 전 운영)도 읽는다", () => {
    const path = join(mkdtempSync(join(tmpdir(), "raddit-old-")), "r.db");
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE page_view (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, path TEXT NOT NULL, ref_host TEXT, utm_source TEXT, visitor TEXT NOT NULL)");
    old.close();
    const out = JSON.parse(execFileSync(process.execPath, [script, path, "--json"], { encoding: "utf8" }));
    expect(out).toMatchObject({ langs: [], tickers: [], feedback: [] });
  });
});
