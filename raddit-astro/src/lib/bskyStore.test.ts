import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSqlite } from "./db";
import { BskyStore, bskyHealth, KEEP_SEC } from "./bskyStore";

const H = 3600;
const T = Date.UTC(2026, 11, 31, 3) / 1000; // 정시
let s: BskyStore;
const mem = () => new BskyStore(new (loadSqlite()!.DatabaseSync)(":memory:"));
const add = (sec: number, did: string, rkey: string, tickers: string[]) =>
  s.apply({ kind: "post", us: sec * 1e6, did, rkey, tickers });
const hour = (ts: number, ticker: string) => {
  const r = s.db.prepare("SELECT authors, posts, authors_24h, posts_24h FROM bsky_hour WHERE ts = ? AND ticker = ?").get(ts, ticker) as any;
  return r ? [r.authors, r.posts, r.authors_24h, r.posts_24h] : null;
};
beforeEach(() => { s = mem(); });
afterEach(() => s.db.close());

describe("BskyStore — 시간별 작성자·글 수", () => {
  it("한 사람이 여러 번 써도 작성자는 한 명, '*' 는 전체", () => {
    add(T + 10, "a", "1", ["NVDA"]); add(T + 20, "a", "2", ["NVDA", "F"]); add(T + 30, "b", "3", ["NVDA"]);
    s.flush();
    expect(hour(T, "NVDA")).toEqual([2, 3, 2, 3]);
    expect(hour(T, "F")).toEqual([1, 1, 1, 1]);
    expect(hour(T, "*")).toEqual([2, 3, 2, 3]);
  });
  it("24시간 작성자 수는 시간을 넘겨도 같은 사람을 한 번만 센다", () => {
    add(T + 10, "a", "1", ["F"]); add(T + H + 10, "a", "2", ["F"]); add(T + H + 20, "b", "3", ["F"]);
    s.flush();
    expect(hour(T, "F")).toEqual([1, 1, 1, 1]);
    expect(hour(T + H, "F")).toEqual([2, 2, 2, 3]);
  });
  it("그 시간에 글이 없어도 최근 24시간에 있던 종목은 0 으로 남는다 — 못 받은 것과 구분", () => {
    add(T + 10, "a", "1", ["F"]); add(T + H + 10, "b", "2", ["NVDA"]);
    s.flush();
    expect(hour(T + H, "F")).toEqual([0, 0, 1, 1]);
  });
  it("24시간이 지난 글은 빠진다", () => {
    add(T + 10, "a", "1", ["F"]); s.flush();
    add(T + 24 * H + 10, "b", "2", ["F"]); s.flush();
    expect(hour(T + 24 * H, "F")).toEqual([1, 1, 1, 1]);
  });
  it("이어 받으며 겹쳐 온 글은 두 번 세지 않는다", () => {
    add(T + 10, "a", "1", ["F"]); s.flush(); add(T + 10, "a", "1", ["F"]); s.flush();
    expect(hour(T, "F")).toEqual([1, 1, 1, 1]);
  });
});

describe("삭제 반영", () => {
  it("글이 지워지면 그 시간의 수를 다시 센다", () => {
    add(T + 10, "a", "1", ["F"]); add(T + 20, "b", "2", ["F"]); s.flush();
    s.apply({ kind: "delete", us: (T + 60) * 1e6, did: "a", rkey: "1" }); s.flush();
    expect(hour(T, "F")).toEqual([1, 1, 1, 1]);
  });
  it("같은 묶음 안에서 올라왔다 지워진 글도 남지 않는다", () => {
    add(T + 10, "a", "1", ["F"]); s.apply({ kind: "delete", us: (T + 11) * 1e6, did: "a", rkey: "1" }); s.flush();
    expect(hour(T, "F")).toBeNull();
  });
  it("지난 시간의 글이 지워지면 그 시간 수만 고치고, 이미 확정한 24시간 값은 다시 만들지 않는다", () => {
    add(T + 10, "a", "1", ["F"]); add(T + 20, "b", "2", ["F"]); add(T + 3 * H, "c", "3", ["F"]); s.flush();
    s.apply({ kind: "delete", us: (T + 3 * H + 5) * 1e6, did: "a", rkey: "1" }); s.flush();
    expect(hour(T, "F")).toEqual([1, 1, 2, 2]);
    expect(hour(T + 3 * H, "F")).toEqual([1, 1, 2, 2]);
  });
  it("계정이 닫히면 그 계정의 글이 모두 빠진다", () => {
    add(T + 10, "a", "1", ["F"]); add(T + 20, "a", "2", ["NVDA"]); add(T + 30, "b", "3", ["F"]); s.flush();
    s.apply({ kind: "gone", us: (T + 60) * 1e6, did: "a" }); s.flush();
    expect(hour(T, "F")).toEqual([1, 1, 1, 1]);
    expect(hour(T, "NVDA")).toBeNull();
  });
});

describe("개인정보", () => {
  const dump = () => JSON.stringify((s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as any[])
    .flatMap(t => s.db.prepare(`SELECT * FROM ${t.name}`).all()), (_, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v));
  it("계정 식별자와 글 주소를 그대로 저장하지 않는다", () => {
    add(T + 10, "did:plc:secretperson", "rkeysecret", ["F"]); s.flush();
    expect(dump()).not.toContain("secret");
  });
  it("약 25시간 뒤에는 작성자 해시가 남지 않고 숫자만 남는다", () => {
    add(T + 10, "a", "1", ["F"]); s.flush();
    s.apply({ kind: "other", us: (T + KEEP_SEC + H) * 1e6, post: true }); s.flush();
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM bsky_post").get()).toMatchObject({ n: 0 });
    expect(hour(T, "F")).toEqual([1, 1, 1, 1]);
  });
  it("지운 해시가 임시 기록(WAL)에도 남지 않게 매시 비운다", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsky-"));
    const db = new (loadSqlite()!.DatabaseSync)(join(dir, "b.db"));
    db.exec("PRAGMA journal_mode = WAL");
    const f = new BskyStore(db);
    f.apply({ kind: "post", us: (T + 10) * 1e6, did: "a", rkey: "1", tickers: ["F"] }); f.flush();
    const wal = () => statSync(join(dir, "b.db-wal")).size;
    expect(wal()).toBeGreaterThan(0);
    f.apply({ kind: "other", us: (T + H) * 1e6, post: true });
    expect(wal()).toBe(0);
    db.close(); rmSync(dir, { recursive: true });
  });
  it("지운 자리를 덮는다", () => expect(s.db.prepare("PRAGMA secure_delete").get()).toMatchObject({ secure_delete: 1 }));
});

describe("이어 받기와 빈 시간", () => {
  it("마지막 수신 시각을 저장해 다시 열어도 이어진다", () => {
    s.apply({ kind: "other", us: (T + 90) * 1e6, post: true }); s.flush();
    expect(new BskyStore(s.db).cursor).toBe((T + 90) * 1e6);
  });
  it("이어 받은 첫 메시지가 한참 뒤면 그 사이를 빈 시간으로 적는다 (시간별로 나눠서)", () => {
    s.apply({ kind: "other", us: (T + 1800) * 1e6, post: true }); s.flush();
    s.resumed(); s.apply({ kind: "other", us: (T + H + 600) * 1e6, post: true }); s.flush();
    const g = Object.fromEntries((s.db.prepare("SELECT ts, gap_s FROM bsky_run").all() as any[]).map(r => [r.ts, r.gap_s]));
    expect(g[T + H]).toBe(600);
    expect(g[T]).toBe(1800 + 1800); // 켜기 전 30분 + 끊긴 30분
  });
  it("바로 이어지면 빈 시간이 없다", () => {
    s.apply({ kind: "other", us: T * 1e6, post: true }); s.flush();
    s.resumed(); s.apply({ kind: "other", us: (T + 2) * 1e6, post: true }); s.flush();
    expect(s.db.prepare("SELECT gap_s, seen FROM bsky_run WHERE ts = ?").get(T)).toMatchObject({ gap_s: 0, seen: 2 });
  });
});

describe("bskyHealth", () => {
  it("마지막 수신이 10분 넘게 지나면 멈춘 것", () => {
    s.apply({ kind: "other", us: T * 1e6, post: true }); s.flush();
    expect(bskyHealth(s.db, (T + 120) * 1000)).toMatchObject({ last_at: new Date(T * 1000).toISOString(), lag_min: 2, stale: false });
    expect(bskyHealth(s.db, (T + 601) * 1000).stale).toBe(true);
  });
  it("받은 적이 없거나 파일을 못 열면 멈춘 것으로 본다", () => {
    expect(bskyHealth(s.db, T * 1000)).toMatchObject({ last_at: null, stale: true });
    expect(bskyHealth(null, T * 1000).stale).toBe(true);
  });
});
