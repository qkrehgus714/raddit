import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "./db";
import { saveMentionSnap } from "./history";
import { buildMentionHistory } from "./mentionHistory";
import { _resetMentionSeriesCache, buildMentionSeries, getMentionSeries } from "./mentionSeries";
import type { MentionItem } from "./upstream";

const H = 3600, D = 86_400;
const T0 = Date.UTC(2026, 11, 1, 0, 0, 0) / 1000;

const it_ = (ticker: string, mentions: number, m24?: number, rank = 1): MentionItem =>
  ({ rank, ticker, mentions, upvotes: 0, mentions_24h_ago: m24 });

beforeEach(() => {
  process.env.RADDIT_DB_PATH = ":memory:";
  closeDb();
  _resetMentionSeriesCache();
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
