import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "./db";
import { saveMentionSnap } from "./history";
import { MARKET, marketFactor } from "./marketFactor";
import { _resetMarketFactorCache, marketFactors } from "./marketFactors";
import type { MentionItem } from "./upstream";

const H = 3600;
const T0 = Date.UTC(2026, 11, 1, 0, 0, 0) / 1000;
const K = 2;
const mi = (ticker: string, mentions: number, m24?: number): MentionItem =>
  ({ rank: 1, ticker, mentions, upvotes: 0, mentions_24h_ago: m24 });

beforeEach(() => { process.env.RADDIT_DB_PATH = ":memory:"; closeDb(); _resetMarketFactorCache(); });
afterEach(() => { closeDb(); delete process.env.RADDIT_DB_PATH; });

describe("marketFactor — 그 시각 전체 종목 배수의 중앙값 (B2)", () => {
  const many = (n: number, m: number, b: number) => Array.from({ length: n }, () => [m, b] as [number, number]);

  it("평소 ≥ MIN_B 인 종목들의 (M+K)/(B+K) 중앙값", () => {
    // 10종목 × (28+2)/(8+2)=3
    expect(marketFactor(many(MARKET.MIN_N, 28, 8), K)).toBeCloseTo(3);
  });

  it("평소가 MIN_B 미만인 종목은 중앙값에서 뺀다 (B=0 이면 배수가 튄다)", () => {
    const pairs = [...many(MARKET.MIN_N, 8, 8), ...many(50, 100, 0)];
    expect(marketFactor(pairs, K)).toBeCloseTo(1);
  });

  it("표본이 MIN_N 미만이면 1 (보정하지 않음)", () => {
    expect(marketFactor(many(MARKET.MIN_N - 1, 28, 8), K)).toBe(1);
  });

  it("극단값은 CLAMP 범위로 자른다", () => {
    expect(marketFactor(many(MARKET.MIN_N, 1000, 8), K)).toBe(MARKET.CLAMP[1]);
    expect(marketFactor(many(MARKET.MIN_N, 0, 100), K)).toBe(MARKET.CLAMP[0]);
  });
});

describe("marketFactors(db) — 이력 프레임별 시장 배수", () => {
  /** n종목이 모두 같은 언급. 평소가 7일 평균이 되도록 9일 쌓는다 */
  function seed(hours: number, f: (i: number) => MentionItem[]) {
    const db = getDb()!;
    for (let i = 0; i < hours; i++) saveMentionSnap(db, T0 + i * H, f(i));
    return db;
  }
  const all = (i: number, m: number) => Array.from({ length: 12 }, (_, k) => mi(`T${k}`, m, m));

  it("평소와 같으면 1, 시장 전체가 3배가 되면 그 시각 약 3", () => {
    const hours = 24 * 9;
    const db = seed(hours, i => all(i, i === hours - 1 ? 28 : 8));
    const f = marketFactors(db);
    expect(f.get(T0 + (hours - 2) * H)).toBeCloseTo(1);
    expect(f.get(T0 + (hours - 1) * H)).toBeCloseTo(3);
  });

  it("새 스냅샷이 쌓이면 이어서 계산하고, 이미 구한 값은 그대로", () => {
    const db = seed(24 * 9, i => all(i, 8));
    const before = new Map(marketFactors(db));
    saveMentionSnap(db, T0 + 24 * 9 * H, all(0, 28));
    const after = marketFactors(db);
    for (const [ts, v] of before) expect(after.get(ts)).toBe(v);
    expect(after.get(T0 + 24 * 9 * H)).toBeCloseTo(3);
  });

  it("이력이 없으면 빈 Map", () => {
    expect(marketFactors(getDb()!).size).toBe(0);
  });
});
