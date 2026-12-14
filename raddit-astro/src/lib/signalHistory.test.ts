import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "./db";
import { saveQuoteSnap } from "./history";
import { saveEvent } from "./signals";
import { signalHistory } from "./signalHistory";
import type { SpikeQuote } from "./upstream";

const H = 3600, D = 86_400;
const NOW = Date.UTC(2026, 11, 14, 8, 0, 0) / 1000;

beforeEach(() => { process.env.RADDIT_DB_PATH = ":memory:"; closeDb(); });
afterEach(() => { closeDb(); delete process.env.RADDIT_DB_PATH; });

const ev = (ticker: string, at: number, o: Record<string, unknown> = {}) => ({
  ticker, kind: "surge" as const, stage: "early" as const, level: "surge" as const, detected_at: at,
  mentions: 21, baseline: 3, baseline_src: "7d" as const, ratio: 4.6, price: 2, p1: 1, p5: 3,
  market_state: "REGULAR", news: null, news_title: null, news_url: null, ...o,
});

describe("signalHistory — 최근 7일 신호 기록 (F2)", () => {
  it("7일 안의 레딧 신호만, 최근 것부터 — 레딧 밖 가격 급등(price_only)은 뺀다", () => {
    const db = getDb()!;
    saveEvent(db, ev("OLD", NOW - 8 * D));
    saveEvent(db, ev("AAA", NOW - 2 * D));
    saveEvent(db, ev("BBB", NOW - H, { kind: "stage_change", stage: "active" }));
    saveEvent(db, ev("PPP", NOW - H, { kind: "price_only", stage: "unrelated", level: null }));
    expect(signalHistory(db, NOW).items.map(r => r.ticker)).toEqual(["BBB", "AAA"]);
  });

  it("당시 가격 옆에 저장된 최근 가격과 그 사이 변화율(사실)을 붙인다", () => {
    const db = getDb()!;
    saveEvent(db, ev("AAA", NOW - 2 * D, { price: 2 }));
    saveQuoteSnap(db, NOW - 3 * H, new Map([["AAA", { price: 2.5 } as unknown as SpikeQuote]]));
    saveQuoteSnap(db, NOW - H, new Map([["AAA", { price: 3 } as unknown as SpikeQuote]]));
    const r = signalHistory(db, NOW).items[0];
    expect(r).toMatchObject({ ticker: "AAA", price: 2, last_price: 3, last_price_at: NOW - H });
    expect(r.change_pct).toBeCloseTo(50);
  });

  it("최근 가격이 없으면 null", () => {
    const db = getDb()!;
    saveEvent(db, ev("AAA", NOW - D));
    expect(signalHistory(db, NOW).items[0]).toMatchObject({ last_price: null, change_pct: null });
  });

  it("DB 가 없으면 빈 목록", () => {
    expect(signalHistory(null, NOW)).toEqual({ days: 7, items: [] });
  });
});
