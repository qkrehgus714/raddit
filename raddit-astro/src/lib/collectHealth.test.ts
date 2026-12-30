import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { closeDb, getDb } from "./db";
import { collectHealth, redditDbPath, redditPostsHealth } from "./collectHealth";

/** 수집 상태 (#252) — 12월 말 언급 이력이 5일, 게시물이 8일 넘게 멈춘 것을 아무도 몰랐다. */

const NOW = Date.UTC(2026, 11, 30, 3, 0, 0), S = NOW / 1000, H = 3600;
let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "raddit-ch-")); process.env.RADDIT_DB_PATH = join(dir, "raddit.db"); closeDb(); });
afterEach(() => { closeDb(); delete process.env.RADDIT_DB_PATH; delete process.env.REDDIT_DB_PATH; });

function reddit(o: { created?: number; success?: number; attempt?: number; latest?: number } = {}) {
  const db = new DatabaseSync(join(dir, "reddit.db"));
  db.exec("CREATE TABLE posts (id TEXT PRIMARY KEY, subreddit TEXT, title TEXT, url TEXT, created_utc INTEGER, fetched_at INTEGER); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  if (o.created) db.prepare("INSERT INTO posts VALUES ('a','s','t','u',?,?)").run(o.created, o.created);
  for (const [k, v] of [["last_success", o.success], ["last_attempt", o.attempt], ["latest_post", o.latest]] as const) if (v) db.prepare("INSERT INTO meta VALUES (?, ?)").run(k, String(v));
  db.close();
}
const mention = (ts: number) => getDb()!.prepare("INSERT INTO mention_snap (ts, ticker, rank, mentions) VALUES (?, 'A', 1, 1)").run(ts);
const at = (key: string) => collectHealth(NOW).items.find(i => i.key === key)!;

describe("collectHealth", () => {
  it("모두 제때 돌면 지연이 없다", () => {
    mention(S - H); reddit({ created: S - 8 * H, success: S - 600, attempt: S - 600 });
    const h = collectHealth(NOW);
    expect(h.items.map(i => [i.key, i.at, i.stale])).toEqual([["history", S - H, false], ["posts", S - 8 * H, false], ["collect", S - 600, false]]);
    expect(h).toMatchObject({ stale: false, retrying: false });
  });
  it("이번처럼 멈추면 셋 다 지연 — 시도는 계속하고 있음도 알린다", () => {
    mention(S - 5 * 24 * H); reddit({ created: S - 12 * 24 * H, success: S - 8 * 24 * H, attempt: S - 600 });
    const h = collectHealth(NOW);
    expect(h.items.every(i => i.stale)).toBe(true);
    expect(h).toMatchObject({ stale: true, retrying: true });
  });
  it("경계: 게시물 24시간", () => {
    reddit({ created: S - 24 * H + 1, success: S - 600 });
    expect(at("posts").stale).toBe(false);
    expect(collectHealth(NOW + 1000).items.find(i => i.key === "posts")!.stale).toBe(true);
  });
  it("판정은 마지막 글 시각 하나로 — 빈 응답을 '성공'으로 적던 12-18~22 도 지연, 성공 기록만 늦으면 정상", () => {
    mention(S - H); reddit({ created: S - 3 * 24 * H, success: S - 600, attempt: S - 600 });
    expect(collectHealth(NOW)).toMatchObject({ stale: true, retrying: true });
    expect(at("collect")).toEqual({ key: "collect", at: S - 600, stale: true });
    closeDb(); process.env.RADDIT_DB_PATH = join(dir = mkdtempSync(join(tmpdir(), "raddit-ch-")), "raddit.db");
    mention(S - H); reddit({ created: S - 5 * H, success: S - 4 * H, attempt: S - 600 });
    expect(collectHealth(NOW)).toMatchObject({ stale: false, retrying: false });
  });
  it("대기를 6시간까지 늘린 수집기도 '돌고 있음'으로 본다", () => {
    reddit({ created: S - 12 * 24 * H, attempt: S - 6.5 * H });
    expect(collectHealth(NOW).retrying).toBe(true);
    expect(collectHealth(NOW + H * 1000).retrying).toBe(false);
  });
  it("글이 다 지워져도 기록해 둔 마지막 글 시각을 쓴다", () => {
    reddit({ latest: S - 40 * 24 * H });
    expect(at("posts")).toMatchObject({ at: S - 40 * 24 * H, stale: true });
    expect(redditPostsHealth(NOW)).toEqual({ last_at: new Date((S - 40 * 24 * H) * 1000).toISOString(), lag_min: 57_600, stale: true });
  });
  it("레딧 DB 를 못 열면 /api/version 에는 null", () => {
    expect(redditPostsHealth(NOW)).toBeNull();
  });
  it("기록이 없거나 파일을 못 열면 정상으로 보이지 않는다", () => {
    expect(collectHealth(NOW).items.map(i => [i.at, i.stale])).toEqual([[null, true], [null, true], [null, true]]);
    closeDb(); reddit();
    expect(at("collect")).toMatchObject({ at: null, stale: true });
  });
  it("경로는 수집기(app.py)와 같은 규칙", () => {
    expect(redditDbPath()).toBe(join(dir, "reddit.db"));
    process.env.REDDIT_DB_PATH = "/x/y.db";
    expect(redditDbPath()).toBe("/x/y.db");
  });
});
