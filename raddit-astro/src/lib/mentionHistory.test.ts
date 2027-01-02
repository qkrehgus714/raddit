import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getDb } from "./db";
import { saveMentionSnap, saveQuoteSnap } from "./history";
import { HISTORY_MAP } from "./mentionHistory";
import type { SpikeQuote } from "./upstream";
import { _resetMentionHistoryCache, buildMentionHistory, getMentionHistory } from "./mentionHistory";
import { _resetMarketFactorCache } from "./marketFactors";
import type { MentionItem } from "./upstream";

const H = 3600;
const T0 = Date.UTC(2026, 11, 1, 0, 0, 0) / 1000;

const it_ = (ticker: string, mentions: number, m24?: number, rank = 1): MentionItem =>
  ({ rank, ticker, mentions, upvotes: 0, mentions_24h_ago: m24 });

beforeEach(() => {
  process.env.RADDIT_DB_PATH = ":memory:";
  closeDb();
  _resetMentionHistoryCache();
  _resetMarketFactorCache();
});
afterEach(() => {
  closeDb();
  delete process.env.RADDIT_DB_PATH;
});

/** hours 개의 시간 스냅샷을 넣는다. f(i) 가 그 시각의 목록. */
function seed(hours: number, f: (i: number) => MentionItem[]) {
  const db = getDb()!;
  for (let i = 0; i < hours; i++) saveMentionSnap(db, T0 + i * H, f(i));
  return db;
}

describe("buildMentionHistory", () => {
  it("이력이 없으면 빈 프레임", () => {
    const db = getDb()!;
    expect(buildMentionHistory(db).frames).toEqual([]);
  });

  it("프레임은 최근 72개만, 오름차순", () => {
    const db = seed(100, () => [it_("AAA", 6, 6)]);
    const h = buildMentionHistory(db);
    expect(h.frames.length).toBe(72);
    expect(h.frames[0]).toBe(T0 + 28 * H);
    expect(h.frames[71]).toBe(T0 + 99 * H);
  });

  it("수집이 빠진 시각은 프레임에서 빠진다", () => {
    const db = getDb()!;
    for (const i of [0, 1, 3]) saveMentionSnap(db, T0 + i * H, [it_("AAA", 6, 1)]);
    expect(buildMentionHistory(db).frames).toEqual([T0, T0 + H, T0 + 3 * H]);
  });

  it("수집 공백이 있어도 최신 기준 72시간 밖 프레임은 넣지 않는다", () => {
    const db = getDb()!;
    for (const i of [0, 10, 30, 80, 100]) saveMentionSnap(db, T0 + i * H, [it_("AAA", 6, 1)]);
    // 100 − 72 = 28 시각 이후만 (정확히 72시간 전은 73번째 칸이라 뺀다)
    expect(buildMentionHistory(db).frames).toEqual([T0 + 30 * H, T0 + 80 * H, T0 + 100 * H]);
    saveMentionSnap(getDb()!, T0 + 172 * H, [it_("AAA", 6, 1)]);
    expect(buildMentionHistory(db).frames).toEqual([T0 + 172 * H]);
  });

  it("7일 창 스냅샷이 48개 미만이면 평소 = mentions_24h_ago", () => {
    const db = seed(10, () => [it_("AAA", 20, 4)]);
    const h = buildMentionHistory(db);
    expect(h.baseline.every(([mode]) => mode === "24h")).toBe(true);
    expect(h.b.AAA.every(v => v === 4)).toBe(true);
  });

  it("48개 이상이면 [t−7일, t−24시간) 평균 — 목록에 없던 시각은 0으로 센다", () => {
    // 0~59시: AAA 는 짝수 시각에만 10, 그 뒤 60~79시는 40
    const db = seed(80, (i) => i < 60 ? (i % 2 === 0 ? [it_("AAA", 10, 0), it_("BBB", 5, 5)] : [it_("BBB", 5, 5)]) : [it_("AAA", 40, 0), it_("BBB", 5, 5)]);
    const h = buildMentionHistory(db);
    const last = h.frames.length - 1; // ts = 79시 → 창 [0, 55) 시 = 55 스냅샷
    expect(h.baseline[last]).toEqual(["7d", 55]);
    expect(h.b.AAA[last]).toBe(Math.round((28 * 10) / 55 * 10) / 10); // 0..54 짝수 28개
  });

  it("등급은 서버 히스테리시스와 같다 — ratio 가 2 이상이면 유지, 아래면 꺼짐", () => {
    // 평소(24h 전) 2. M: 10 → 판정 surge(×3), 7 → ×2.25 유지, 5 → ×1.75 꺼짐
    const ms = [10, 7, 5];
    const db = seed(3, (i) => [it_("AAA", ms[i], 2)]);
    expect(buildMentionHistory(db, { minPeak: 5 }).lv.AAA).toBe("u" + "u" + "-");
  });

  it("최대 언급 5 미만 종목과 잡음 티커는 빠진다", () => {
    const db = seed(3, () => [it_("AAA", 4, 1), it_("BBB", 6, 6), it_("AG", 50, 1)]);
    expect(buildMentionHistory(db).tickers).toEqual(["BBB"]);
  });

  it("종목 상한 — 신호였던 종목이 먼저, 다음은 최대 언급 순", () => {
    const db = seed(2, () => [it_("BIG", 90, 90), it_("SIG", 12, 1), it_("MID", 30, 30)]);
    expect(buildMentionHistory(db, { maxTickers: 2 }).tickers).toEqual(["SIG", "BIG"]);
  });

  it("평소는 소수 1자리, 목록에 없던 시각은 null", () => {
    const db = seed(3, (i) => i === 1 ? [] : [it_("AAA", 6, 3)]);
    const h = buildMentionHistory(db);
    expect(h.frames.length).toBe(2); // 빈 시각은 행이 없어 프레임도 없다
    const db2 = seed(3, (i) => i === 1 ? [it_("BBB", 6, 1)] : [it_("AAA", 6, 3), it_("BBB", 6, 1)]);
    const h2 = buildMentionHistory(db2);
    expect(h2.m.AAA[1]).toBeNull();
    expect(h2.b.AAA[1]).toBeNull();
  });
});

describe("getMentionHistory", () => {
  it("DB 가 없으면 빈 결과", () => {
    expect(getMentionHistory(null).frames).toEqual([]);
  });

  it("최신 ts 가 같으면 다시 계산하지 않는다", () => {
    const db = seed(3, () => [it_("AAA", 6, 1)]);
    const spy = vi.spyOn(db, "prepare");
    getMentionHistory(db);
    const first = spy.mock.calls.length;
    getMentionHistory(db);
    expect(spy.mock.calls.length - first).toBe(1); // MAX(ts) 한 번만
    saveMentionSnap(db, T0 + 3 * H, [it_("AAA", 6, 1)]);
    const h = getMentionHistory(db);
    expect(h.frames.at(-1)).toBe(T0 + 3 * H);
  });

  it("쓰기 쿼리를 내지 않는다 (읽기 전용 운영 경로)", () => {
    const db = seed(3, () => [it_("AAA", 6, 1)]);
    const spy = vi.spyOn(db, "prepare");
    const exec = vi.spyOn(db, "exec");
    getMentionHistory(db);
    for (const [sql] of spy.mock.calls) expect(String(sql)).toMatch(/^\s*SELECT/i);
    expect(exec).not.toHaveBeenCalled();
  });
});

describe("buildMentionHistory — 시장 보정 평소 (B2)", () => {
  const crowd = (m: number) => Array.from({ length: 12 }, (_, k) => it_(`C${k}`, m, m));
  it("시장 전체가 3배가 된 시각엔 같이 오른 종목이 신호가 아니고, 평소는 보정값", () => {
    const hours = 24 * 9;
    const db = seed(hours, i => crowd(i === hours - 1 ? 28 : 8));
    const h = buildMentionHistory(db);
    expect(h.lv.C0.slice(-1)).toBe("-");
    expect(h.b.C0[h.b.C0.length - 1]).toBeCloseTo(24, 0);
  });

  it("시장이 그대로일 때 혼자 뛴 종목은 신호", () => {
    const hours = 24 * 9;
    const db = seed(hours, i => [...crowd(8), it_("ZZZ", i === hours - 1 ? 40 : 6, 6)]);
    expect(buildMentionHistory(db).lv.ZZZ.slice(-1)).not.toBe("-");
  });
});

describe("buildMentionHistory — 소형주 자리 (F1)", () => {
  const q = (price: number) => ({ price } as unknown as SpikeQuote);
  /** 대형주 big개(언급 많음, $100) + 소형주 small개(언급 적음, $2). 소형주 i 는 마지막 시각에 6+i 회 */
  function seedMix(big: number, small: number) {
    const db = getDb()!;
    for (let h = 0; h < 30; h++) {
      const ts = T0 + h * H;
      const items = [
        ...Array.from({ length: big }, (_, k) => it_(`B${k}`, 100 + k, 100 + k)),
        ...Array.from({ length: small }, (_, k) => it_(`S${k}`, h === 29 ? 6 + k : 5, 1)),
      ];
      saveMentionSnap(db, ts, items);
      saveQuoteSnap(db, ts, new Map([
        ...Array.from({ length: big }, (_, k) => [`B${k}`, q(100)] as [string, SpikeQuote]),
        ...Array.from({ length: small }, (_, k) => [`S${k}`, q(2)] as [string, SpikeQuote]),
      ]));
    }
    return db;
  }

  it("대형주가 상한을 넘게 많아도 $5 미만 종목에 자리를 남긴다", () => {
    const h = buildMentionHistory(seedMix(80, 5));
    expect(h.tickers.length).toBe(HISTORY_MAP.MAX_TICKERS);
    for (const k of [0, 1, 2, 3, 4]) expect(h.tickers).toContain(`S${k}`);
    expect([...(h.small ?? [])].sort()).toEqual(["S0", "S1", "S2", "S3", "S4"]);
  });

  it("소형주가 자리보다 많으면 배수가 큰 순으로 고른다", () => {
    const h = buildMentionHistory(seedMix(80, HISTORY_MAP.SMALL_SLOTS + 5));
    const picked = h.tickers.filter(t => t.startsWith("S"));
    // 남겨 둔 자리는 배수 큰 순(S24 … S5)으로 찬다
    for (let k = 5; k < HISTORY_MAP.SMALL_SLOTS + 5; k++) expect(picked).toContain(`S${k}`);
    // 배수가 가장 작고 신호도 아니었던 S0 은 빠진다 (S1~S4 는 관찰 등급이라 '신호였던 종목 먼저' 규칙으로 남는다)
    expect(picked).not.toContain("S0");
  });

  it("소형주가 없으면 자리를 대형주로 채운다", () => {
    const h = buildMentionHistory(seedMix(80, 0));
    expect(h.tickers.length).toBe(HISTORY_MAP.MAX_TICKERS);
    expect(h.small).toEqual([]);
  });
});
