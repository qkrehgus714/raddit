/**
 * Bluesky 종목 언급 저장 (bsky.db). 언급 이력(mention_snap)과 파일부터 나눈다.
 *
 * 남기는 것: 시간별 종목당 작성자 수·글 수. 본문·계정 이름·식별자·글 주소는 남기지 않는다.
 * 작성자를 한 번만 세려고 열쇠로 섞은 해시를 두는데, 25시간 안에 지우고 자리를 0 으로 덮는다.
 */
import type { DatabaseSync } from "node:sqlite";
import { createHmac, randomBytes } from "node:crypto";
import type { BskyEvent } from "./bskyParse";

const H = 3600;
/** 글 행을 두는 기간. 지금 시각의 정시부터 거꾸로 24시간이라 실제로는 최대 25시간이다. */
export const KEEP_SEC = 24 * H;
/** 이어 받은 첫 메시지가 이보다 뒤면 그 사이를 못 받은 것으로 적는다 */
const GAP_MIN_SEC = 30;
/** 늘 초당 수십 건이 온다. 이만큼 조용하면 멈춘 것이다 */
const STALE_SEC = 600;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS bsky_hour (
  ts          INTEGER NOT NULL,   -- 정시(epoch sec). 그 시각부터 한 시간
  ticker      TEXT    NOT NULL,   -- '*' = 종목이 하나라도 있는 글 전체
  authors     INTEGER NOT NULL,
  posts       INTEGER NOT NULL,
  authors_24h INTEGER NOT NULL,   -- 그 시간이 끝나는 시점까지 24시간. 급증 판단은 이 값으로 한다
  posts_24h   INTEGER NOT NULL,
  PRIMARY KEY (ts, ticker)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_bsky_hour_ticker ON bsky_hour(ticker, ts);
-- 그 시간을 얼마나 받았는지. gap_s 가 크면 평소값에서 빼야 한다
CREATE TABLE IF NOT EXISTS bsky_run (
  ts    INTEGER PRIMARY KEY,
  seen  INTEGER NOT NULL DEFAULT 0,   -- 받은 새 글 전체(종목이 없는 글 포함)
  gap_s INTEGER NOT NULL DEFAULT 0    -- 받지 못한 초
);
-- 최대 25시간만 두는 행. p = 글 해시(삭제 반영용), a = 작성자 해시
CREATE TABLE IF NOT EXISTS bsky_post (
  p      BLOB    NOT NULL,
  ticker TEXT    NOT NULL,
  a      BLOB    NOT NULL,
  ts     INTEGER NOT NULL,
  PRIMARY KEY (p, ticker)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_bsky_post_ts ON bsky_post(ts);
CREATE INDEX IF NOT EXISTS idx_bsky_post_a ON bsky_post(a);
CREATE TABLE IF NOT EXISTS bsky_meta (key TEXT PRIMARY KEY, value);
`;

const hourOf = (sec: number) => Math.floor(sec / H) * H;
type Op = { p: Buffer; a: Buffer; ts: number; tickers: string[] } | { del: Buffer } | { gone: Buffer };

export class BskyStore {
  /** 마지막으로 받은 메시지 시각(마이크로초). 여기부터 이어 받는다 */
  cursor: number | null;
  private key: Buffer;
  private ops: Op[] = [];
  private seen = new Map<number, number>();
  private gaps = new Map<number, number>();
  private checkGap = true;

  constructor(readonly db: DatabaseSync) {
    db.exec("PRAGMA secure_delete = ON");
    db.exec("PRAGMA busy_timeout = 1000");
    db.exec(SCHEMA);
    let key = this.meta("key") as Uint8Array | null;
    if (!key) this.setMeta("key", key = randomBytes(32));
    this.key = Buffer.from(key);
    this.cursor = (this.meta("cursor") as number | null) ?? null;
  }

  meta(key: string): unknown {
    return (this.db.prepare("SELECT value FROM bsky_meta WHERE key = ?").get(key) as { value: unknown } | undefined)?.value ?? null;
  }
  setMeta(key: string, value: string | number | Uint8Array): void {
    this.db.prepare("INSERT OR REPLACE INTO bsky_meta (key, value) VALUES (?, ?)").run(key, value);
  }

  private hash(s: string): Buffer {
    return createHmac("sha256", this.key).update(s).digest().subarray(0, 12);
  }

  /** 다시 연결했다 — 다음 메시지에서 빈 시간을 잰다 */
  resumed(): void { this.checkGap = true; }

  apply(e: BskyEvent): void {
    const sec = Math.floor(e.us / 1e6), hour = hourOf(sec);
    const prev = this.cursor == null ? null : Math.floor(this.cursor / 1e6);
    // 시간이 바뀌기 전에 앞 시간을 확정한다. 그 시간의 24시간 창에 필요한 행이 아직 다 있을 때
    if (prev != null && hour > hourOf(prev)) {
      this.flush();
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); // 지운 해시가 WAL 에 남지 않게 매시 비운다
    }
    if (this.checkGap) {
      this.checkGap = false;
      const from = prev ?? hour;
      if (sec - from > GAP_MIN_SEC) this.addGap(from, sec);
    }
    if (this.cursor == null || e.us > this.cursor) {
      this.cursor = e.us;
      if (e.kind === "post" || (e.kind === "other" && e.post)) this.seen.set(hour, (this.seen.get(hour) ?? 0) + 1);
    }
    // 식별자는 여기서 바로 해시로 바꾼다 — 메모리에도 쌓아 두지 않는다
    if (e.kind === "post") this.ops.push({ p: this.hash(`${e.did}/${e.rkey}`), a: this.hash(e.did), ts: sec, tickers: ["*", ...e.tickers] });
    else if (e.kind === "delete") this.ops.push({ del: this.hash(`${e.did}/${e.rkey}`) });
    else if (e.kind === "gone") this.ops.push({ gone: this.hash(e.did) });
  }

  private addGap(from: number, to: number): void {
    for (let h = hourOf(from); h < to; h += H) {
      this.gaps.set(h, (this.gaps.get(h) ?? 0) + Math.min(to, h + H) - Math.max(from, h));
    }
  }

  /** 모아 둔 것을 한 번에 저장하고, 달라진 시간의 수를 다시 센다. */
  flush(): void {
    if (this.cursor == null) return;
    const { db } = this;
    const now = hourOf(Math.floor(this.cursor / 1e6));
    const dirty = new Set<number>();
    db.exec("BEGIN IMMEDIATE");
    try {
      const ins = db.prepare("INSERT OR IGNORE INTO bsky_post (p, ticker, a, ts) VALUES (?, ?, ?, ?)");
      const drop = (col: "p" | "a", h: Buffer) => {
        const hit = db.prepare(`SELECT DISTINCT ts FROM bsky_post WHERE ${col} = ?`).all(h) as Array<{ ts: number }>;
        if (!hit.length) return;
        for (const r of hit) dirty.add(hourOf(r.ts));
        db.prepare(`DELETE FROM bsky_post WHERE ${col} = ?`).run(h);
      };
      for (const o of this.ops) {
        if ("p" in o) { dirty.add(hourOf(o.ts)); for (const t of o.tickers) ins.run(o.p, t, o.a, o.ts); }
        else if ("del" in o) drop("p", o.del);
        else drop("a", o.gone);
      }
      db.prepare("DELETE FROM bsky_post WHERE ts < ?").run(now - KEEP_SEC);
      dirty.add(now);
      for (const h of dirty) this.count(h, h >= now - H);
      const run = db.prepare(
        "INSERT INTO bsky_run (ts, seen, gap_s) VALUES (?, ?, ?) ON CONFLICT(ts) DO UPDATE SET seen = seen + excluded.seen, gap_s = gap_s + excluded.gap_s");
      for (const h of new Set([...this.seen.keys(), ...this.gaps.keys()])) run.run(h, this.seen.get(h) ?? 0, this.gaps.get(h) ?? 0);
      this.setMeta("cursor", this.cursor);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    this.ops = []; this.seen.clear(); this.gaps.clear();
  }

  /** whole: 24시간 창에 필요한 행이 다 있는 시간. 아니면 그 시간의 수만 고치고 24시간 값은 그대로 둔다. */
  private count(h: number, whole: boolean): void {
    if (whole) {
      this.db.prepare("DELETE FROM bsky_hour WHERE ts = ?").run(h);
      this.db.prepare(
        `INSERT INTO bsky_hour (ts, ticker, authors, posts, authors_24h, posts_24h)
         SELECT ?1, ticker, COUNT(DISTINCT CASE WHEN ts >= ?1 THEN a END), SUM(ts >= ?1), COUNT(DISTINCT a), COUNT(*)
         FROM bsky_post WHERE ts >= ?2 AND ts < ?3 GROUP BY ticker`).run(h, h + H - KEEP_SEC, h + H);
      return;
    }
    this.db.prepare(
      `UPDATE bsky_hour SET
         authors = (SELECT COUNT(DISTINCT a) FROM bsky_post p WHERE p.ticker = bsky_hour.ticker AND p.ts >= ?1 AND p.ts < ?2),
         posts   = (SELECT COUNT(*) FROM bsky_post p WHERE p.ticker = bsky_hour.ticker AND p.ts >= ?1 AND p.ts < ?2)
       WHERE ts = ?1 AND posts > 0`).run(h, h + H);
  }
}

export interface BskyHealth { last_at: string | null; lag_min: number | null; stale: boolean }

/** /api/version 용. 읽지 못하면 멈춘 것으로 본다. */
export function bskyHealth(db: DatabaseSync | null, nowMs: number = Date.now()): BskyHealth {
  let us: number | null = null;
  try {
    us = (db?.prepare("SELECT value FROM bsky_meta WHERE key = 'cursor'").get() as { value: number } | undefined)?.value ?? null;
  } catch { /* 아래에서 멈춤으로 */ }
  if (us == null) return { last_at: null, lag_min: null, stale: true };
  const lag = nowMs / 1000 - us / 1e6;
  return { last_at: new Date(us / 1000).toISOString(), lag_min: Math.max(0, Math.floor(lag / 60)), stale: lag >= STALE_SEC };
}
