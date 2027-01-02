import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { closeDb, getDb } from "./db";
import { saveMentionSnap } from "./history";
import { buildMentionHistory } from "./mentionHistory";
import { _resetMentionSeriesCache, buildEstimate, buildMentionSeries, getMentionSeries } from "./mentionSeries";
import { _resetMarketFactorCache } from "./marketFactors";
import type { MentionItem } from "./upstream";

const H = 3600, D = 86_400;
const T0 = Date.UTC(2026, 11, 1, 0, 0, 0) / 1000;

const it_ = (ticker: string, mentions: number, m24?: number, rank = 1): MentionItem =>
  ({ rank, ticker, mentions, upvotes: 0, mentions_24h_ago: m24 });

beforeEach(() => {
  process.env.RADDIT_DB_PATH = ":memory:";
  closeDb();
  _resetMentionSeriesCache();
  _resetMarketFactorCache();
});
afterEach(() => {
  closeDb();
  delete process.env.RADDIT_DB_PATH;
});

function seed(hours: number, f: (i: number) => MentionItem[]) {
  const db = getDb()!;
  for (let i = 0; i < hours; i++) saveMentionSnap(db, T0 + i * H, f(i));
  return db;
}

describe("buildMentionSeries", () => {
  it("평소는 그 시각 시장 배수를 곱한 값 (B2) — 지도와 같은 평소", () => {
    const hours = 24 * 9;
    const crowd = (m: number) => Array.from({ length: 12 }, (_, k) => it_(`C${k}`, m, m));
    const db = seed(hours, i => crowd(i === hours - 1 ? 28 : 8));
    const s = buildMentionSeries(db, "C0");
    expect(s.b[s.b.length - 2]).toBeCloseTo(8, 0);
    expect(s.b[s.b.length - 1]).toBeCloseTo(24, 0);
  });

  it("마지막 정시 스냅샷의 레딧 순위를 rank 로 준다 (B1)", () => {
    const db = seed(3, i => [it_("AAA", 6, 2, 7 + i)]);
    expect(buildMentionSeries(db, "AAA").rank).toBe(9);
  });

  it("마지막 스냅샷에 없으면 rank=null", () => {
    const db = seed(3, i => (i === 2 ? [it_("BBB", 3, 1)] : [it_("AAA", 6, 2, 4)]));
    expect(buildMentionSeries(db, "AAA").rank).toBeNull();
  });

  it("이력이 없으면 빈 시계열", () => {
    const s = buildMentionSeries(getDb()!, "AAA");
    expect(s).toMatchObject({ ticker: "AAA", t: [], m: [], b: [], since: null });
  });

  it("모든 시간 프레임을 넣고, 그 시각 목록에 없던 종목은 m=null", () => {
    const db = seed(4, i => (i === 2 ? [it_("BBB", 3, 1)] : [it_("AAA", 6, 2), it_("BBB", 3, 1)]));
    const s = buildMentionSeries(db, "AAA");
    expect(s.t).toEqual([T0, T0 + H, T0 + 2 * H, T0 + 3 * H]);
    expect(s.m).toEqual([6, 6, null, 6]);
    expect(s.b).toEqual([2, 2, null, 2]); // 48 스냅샷 전 → 평소 = 24시간 전 값
    expect(s.since).toBe(T0);
  });

  it("72시간 창보다 긴 이력도 전부 준다", () => {
    const db = seed(200, () => [it_("AAA", 6, 2)]);
    const s = buildMentionSeries(db, "AAA");
    expect(s.t.length).toBe(200);
  });

  it("days 상한 밖 프레임은 뺀다", () => {
    const db = seed(24 * 5, () => [it_("AAA", 6, 2)]);
    const s = buildMentionSeries(db, "AAA", { days: 2 });
    expect(s.t[0]).toBe(T0 + (24 * 5 - 1) * H - 2 * D);
    expect(s.t[s.t.length - 1]).toBe(T0 + (24 * 5 - 1) * H);
  });

  it("평소(기준선)는 언급 지도 이력과 같은 값 — 7일 모드 포함", () => {
    // 10일치, AAA 는 들쭉날쭉, 가끔 목록 밖
    const db = seed(24 * 10, i => (i % 7 === 3 ? [it_("ZZZ", 9, 1)] : [it_("AAA", 5 + (i % 11), 4), it_("ZZZ", 9, 1)]));
    const s = buildMentionSeries(db, "AAA");
    const h = buildMentionHistory(db);
    const off = s.t.indexOf(h.frames[0]);
    expect(off).toBeGreaterThan(0);
    expect(s.b.slice(off)).toEqual(h.b["AAA"]);
    expect(s.m.slice(off)).toEqual(h.m["AAA"]);
  });

  it("티커는 대문자로 맞춘다", () => {
    const db = seed(2, () => [it_("AAA", 6, 2)]);
    expect(buildMentionSeries(db, "aaa").m).toEqual([6, 6]);
  });
});

describe("getMentionSeries", () => {
  it("DB 가 없으면 빈 시계열", () => {
    expect(getMentionSeries(null, "AAA").t).toEqual([]);
  });

  it("최신 ts 가 같으면 캐시, 새 스냅샷이 들어오면 다시 계산", () => {
    const db = seed(2, () => [it_("AAA", 6, 2)]);
    const a = getMentionSeries(db, "AAA");
    expect(getMentionSeries(db, "AAA")).toBe(a);
    saveMentionSnap(db, T0 + 2 * H, [it_("AAA", 9, 2)]);
    expect(getMentionSeries(db, "AAA").m).toEqual([6, 6, 9]);
  });
});

// ── 보관소 추정 (#199) — raddit-reddit/backfill.py 가 만드는 테이블 ──
const BACKFILL_DDL = `
CREATE TABLE IF NOT EXISTS mention_backfill (ticker TEXT PRIMARY KEY, source TEXT NOT NULL DEFAULT 'arctic_shift',
  method TEXT NOT NULL, status TEXT NOT NULL, rank INTEGER, ratio REAL, corr REAL, n_overlap INTEGER,
  est_from INTEGER, hist_start INTEGER, overlap_end INTEGER, note TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS mention_backfill_hour (ticker TEXT NOT NULL, sub TEXT NOT NULL, kind TEXT NOT NULL,
  ts INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (ticker, sub, kind, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mention_backfill_chunk (ticker TEXT NOT NULL, sub TEXT NOT NULL, kind TEXT NOT NULL,
  after INTEGER NOT NULL, before INTEGER NOT NULL, done_at INTEGER NOT NULL, PRIMARY KEY (ticker, sub, kind, after)) WITHOUT ROWID;`;

describe("buildMentionSeries — 보관소 추정(est)", () => {
  // 이력 시작 12-04(금) 00:00 UTC, 보관소 11-30(월) ~ 12-04
  const HS = Date.UTC(2026, 11, 4) / 1000;
  const FROM = Date.UTC(2026, 10, 30) / 1000;
  const close = (d: number) => Date.UTC(2026, 11, d, 21) / 1000; // EST 16:00 ET

  function seedBackfill(status: string, ratio = 0.5) {
    const db = getDb()!;
    saveMentionSnap(db, HS + 21 * H, [it_("AAA", 10, 8)]);
    db.exec(BACKFILL_DDL);
    db.prepare("INSERT INTO mention_backfill (ticker, method, status, ratio, corr, est_from, hist_start) VALUES (?,?,?,?,?,?,?)")
      .run("AAA", "agg", status, ratio, 0.9, FROM, HS);
    const ins = db.prepare("INSERT INTO mention_backfill_hour VALUES ('AAA', ?, 'comments', ?, ?)");
    for (let t = FROM; t < HS; t += H) { ins.run("wallstreetbets", t, 2); ins.run("stocks", t, 1); }
    return db;
  }

  it("백필 테이블이 없으면 est 는 null", () => {
    const db = seed(2, () => [it_("AAA", 6, 2)]);
    expect(buildMentionSeries(db, "AAA").est).toBeNull();
  });

  it("ready 종목: 이력 시작 전 평일 장 마감마다 직전 24시간 합 × 비율", () => {
    const s = buildMentionSeries(seedBackfill("ready"), "AAA");
    expect(s.est).not.toBeNull();
    // 11-30 마감은 직전 24시간이 보관소 시작 전에 걸쳐 빠진다 → 12-01·02·03
    expect(s.est!.t).toEqual([close(1), close(2), close(3)]);
    expect(s.est!.m).toEqual([36, 36, 36]); // (2+1)×24 × 0.5
    expect(s.est).toMatchObject({ source: "arctic_shift", ratio: 0.5, corr: 0.9, until: HS });
  });

  it("보정에서 빠진 종목(excluded)·대기 중은 est 를 주지 않는다", () => {
    expect(buildMentionSeries(seedBackfill("excluded"), "AAA").est).toBeNull();
    closeDb(); _resetMentionSeriesCache();
    expect(buildMentionSeries(seedBackfill("waiting"), "AAA").est).toBeNull();
  });

  it("보정 행과 시간별 자료를 한 읽기 스냅샷에서 본다 — 사이에 백필이 초기화해도 0 추정선이 나오지 않는다", () => {
    const path = join(mkdtempSync(join(tmpdir(), "raddit-est-")), "raddit.db");
    const a = new DatabaseSync(path);
    a.exec("PRAGMA journal_mode = WAL");
    a.exec(BACKFILL_DDL);
    a.prepare("INSERT INTO mention_backfill (ticker, method, status, ratio, corr, est_from, hist_start) VALUES ('AAA','agg','ready',0.5,0.9,?,?)").run(FROM, HS);
    const ins = a.prepare("INSERT INTO mention_backfill_hour VALUES ('AAA', 'stocks', 'comments', ?, 1)");
    for (let t = FROM; t < HS; t += H) ins.run(t);
    const writer = new DatabaseSync(path);
    // 백필이 원문 방식으로 바꾸며 초기화하는 순간을 보정 행 조회와 시간별 조회 사이에 끼운다
    const racy = new Proxy(a, {
      get(target, key) {
        if (key === "prepare") return (sql: string) => {
          if (sql.includes("FROM mention_backfill_hour")) {
            writer.exec("BEGIN; DELETE FROM mention_backfill_hour WHERE ticker='AAA'; UPDATE mention_backfill SET status='pending' WHERE ticker='AAA'; COMMIT;");
          }
          return target.prepare(sql);
        };
        const v = (target as any)[key];
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const est = buildEstimate(racy as DatabaseSync, "AAA");
    expect(est?.m).toEqual([12, 12, 12]); // 24 × 1 × 0.5 — 초기화 전 자료 그대로
    expect(a.prepare("SELECT status FROM mention_backfill").get()).toEqual({ status: "pending" }); // 트랜잭션은 닫혔다
    a.close(); writer.close();
  });

  // 받는 중(partial·pending) — 9 서브레딧 × 글·댓글 = 18 조합의 받은 청크
  const SUBS = ["wallstreetbets", "stocks", "options", "WallStreetbetsELITE", "Wallstreetbetsnew", "SPACs", "investing", "Daytrading", "pennystocks"];
  function seedChunks(db: ReturnType<typeof getDb>, skip?: { sub: string; kind: string; day: number }) {
    const ins = db!.prepare("INSERT INTO mention_backfill_chunk VALUES ('AAA', ?, ?, ?, ?, 0)");
    for (const sub of SUBS) for (const kind of ["comments", "posts"]) for (let d = FROM; d < HS; d += D) {
      if (skip && skip.sub === sub && skip.kind === kind && skip.day === d) continue;
      ins.run(sub, kind, d, d + D);
    }
  }

  it("받는 중(partial)이어도 잠정 상관이 0.6 이상이면 그리고, 못 받은 날은 0 이 아니라 null", () => {
    const db = seedBackfill("partial");
    seedChunks(db, { sub: "stocks", kind: "posts", day: Date.UTC(2026, 11, 2) / 1000 });
    const s = buildMentionSeries(db, "AAA");
    expect(s.est?.complete).toBe(false);
    expect(s.est!.t).toEqual([close(1), close(2), close(3)]);
    // 12-02 21:00 마감의 직전 24시간(12-01 21:00~12-02 21:00)과 12-03 마감(12-02 21:00~)이 못 받은 12-02 에 걸친다
    expect(s.est!.m).toEqual([36, null, null]);
  });

  it("받는 중이라도 잠정 상관이 낮거나 비율이 없으면 그리지 않는다", () => {
    const db = seedBackfill("partial");
    seedChunks(db);
    db.prepare("UPDATE mention_backfill SET corr = 0.4").run();
    expect(buildMentionSeries(db, "AAA").est).toBeNull();
    db.prepare("UPDATE mention_backfill SET corr = 0.9, ratio = NULL").run();
    expect(buildMentionSeries(db, "AAA").est).toBeNull();
  });

  it("조합 하나라도 청크가 전혀 없으면 그 구간은 모두 빈 칸 → est 없음", () => {
    const db = seedBackfill("pending");
    seedChunks(db);
    db.prepare("DELETE FROM mention_backfill_chunk WHERE sub = 'pennystocks' AND kind = 'posts'").run();
    expect(buildMentionSeries(db, "AAA").est).toBeNull();
  });

  it("ready 는 청크 기록 없이도 complete", () => {
    expect(buildMentionSeries(seedBackfill("ready"), "AAA").est?.complete).toBe(true);
  });

  it("새 스냅샷이 없어도 백필 보정이 끝나면 캐시를 다시 계산한다", () => {
    const db = seedBackfill("waiting");
    expect(getMentionSeries(db, "AAA").est).toBeNull();
    db.prepare("UPDATE mention_backfill SET status = 'ready', updated_at = 123 WHERE ticker = 'AAA'").run();
    expect(getMentionSeries(db, "AAA").est?.t.length).toBe(3);
  });
});
