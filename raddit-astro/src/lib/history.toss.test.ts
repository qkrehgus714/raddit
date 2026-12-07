import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyTossBidAsk, collectOnce } from "./history";
import { closeDb, getDb } from "./db";
import type { SpikeQuote } from "./upstream";

beforeEach(() => { process.env.RADDIT_DB_PATH = ":memory:"; closeDb(); });
afterEach(() => { closeDb(); });

const readQuoteRow = (ticker: string) =>
  getDb()!.prepare("SELECT * FROM quote_snap WHERE ticker = ?").get(ticker) as any;

const yahoo = (over: Partial<SpikeQuote> = {}): SpikeQuote => ({
  price: 100, ext_price: null, volume: 1000, avg_vol_10d: 900,
  market_state: "REGULAR", name: "Test", day_change_pct: 1, regular_time: null,
  bid: 90, ask: 110, bid_size: 7, ask_size: 8, quote_type: "EQUITY", ...over,
});

describe("applyTossBidAsk", () => {
  it("호가 4필드를 토스 값으로 바꾼다", () => {
    const out = applyTossBidAsk(
      new Map([["AAPL", yahoo()]]),
      new Map([["AAPL", { bid: 310.2, ask: 310.44, bid_size: 40, ask_size: 480 }]]),
    );
    expect(out.get("AAPL")).toMatchObject({ bid: 310.2, ask: 310.44, bid_size: 40, ask_size: 480 });
  });

  it("가격·거래량·세션 등 나머지 필드는 야후 값을 그대로 둔다", () => {
    const out = applyTossBidAsk(
      new Map([["AAPL", yahoo()]]),
      new Map([["AAPL", { bid: 1, ask: 2, bid_size: 3, ask_size: 4 }]]),
    );
    expect(out.get("AAPL")).toMatchObject({
      price: 100, volume: 1000, avg_vol_10d: 900, market_state: "REGULAR",
      name: "Test", day_change_pct: 1,
    });
  });

  /**
   * 폴백 금지가 이 함수의 핵심이다. 야후 호가는 결손만이 아니라 **틀린 값**을 준다
   * (bid>ask 역전, 47% 스프레드). 체결 모델에 유령 스프레드가 들어가면 그대로
   * 가짜 손익이 되므로, 토스가 못 준 종목은 호가 없음으로 남긴다.
   */
  it("토스에 없는 종목은 야후 호가로 되돌아가지 않고 null 이 된다", () => {
    const out = applyTossBidAsk(new Map([["PLTR", yahoo({ bid: 111, ask: 180.17 })]]), new Map());
    expect(out.get("PLTR")).toMatchObject({ bid: null, ask: null, bid_size: null, ask_size: null });
  });

  it("토스 호가가 비어 있어도 야후 값으로 되돌아가지 않는다", () => {
    const out = applyTossBidAsk(
      new Map([["TWO", yahoo()]]),
      new Map([["TWO", { bid: null, ask: null, bid_size: null, ask_size: null }]]),
    );
    expect(out.get("TWO")).toMatchObject({ bid: null, ask: null });
  });

  it("토스 조회가 통째로 실패해도 시세 자체는 남긴다", () => {
    const out = applyTossBidAsk(new Map([["AAPL", yahoo()]]), new Map());
    expect(out.get("AAPL")?.price).toBe(100);
    expect(out.size).toBe(1);
  });

  // 야후가 못 준 종목은 quote_snap 행 자체가 없다 — 토스만 있다고 행을 만들지 않는다.
  it("야후에 없는 종목을 토스만 보고 새로 만들지 않는다", () => {
    const out = applyTossBidAsk(
      new Map(),
      new Map([["AAPL", { bid: 1, ask: 2, bid_size: 3, ask_size: 4 }]]),
    );
    expect(out.size).toBe(0);
  });

  it("원본 Map 을 건드리지 않는다", () => {
    const src = new Map([["AAPL", yahoo()]]);
    applyTossBidAsk(src, new Map([["AAPL", { bid: 1, ask: 2, bid_size: 3, ask_size: 4 }]]));
    expect(src.get("AAPL")?.bid).toBe(90);
  });
});

// ── 수집 흐름에 실제로 붙어 있는가 ──
// applyTossBidAsk 가 아무리 옳아도 collectOnce 가 부르지 않으면 DB 에는 야후 호가가 쌓인다.

describe("collectOnce 의 호가 공급원", () => {
  const items = [{ ticker: "ASTS", name: "AST", mentions: 100, rank: 1, upvotes: 0, mentions_24h_ago: 0 }] as any;
  const base = () => ({
    fetchMentions: async () => items,
    fetchSpikeQuotes: async () => new Map([["ASTS", yahoo()]]),
  });

  it("야후가 준 종목들로 토스 호가를 조회한다", async () => {
    const seen: string[][] = [];
    await collectOnce({
      ...base(),
      fetchOrderbooks: async (t) => { seen.push(t); return new Map(); },
    }, Date.UTC(2026, 7, 27, 13, 0, 12));
    expect(seen).toEqual([["ASTS"]]);
  });

  it("저장되는 시세의 호가는 토스 값이다", async () => {
    await collectOnce({
      ...base(),
      fetchOrderbooks: async () => new Map([["ASTS", { bid: 4.1, ask: 4.11, bid_size: 20, ask_size: 30 }]]),
    }, Date.UTC(2026, 7, 27, 13, 0, 12));
    const row = readQuoteRow("ASTS");
    expect(row).toMatchObject({ bid: 4.1, ask: 4.11, bid_size: 20, ask_size: 30 });
  });

  it("토스 조회가 통째로 실패해도 시세는 저장하고 호가만 비운다", async () => {
    const r = await collectOnce({
      ...base(),
      fetchOrderbooks: async () => { throw new Error("edge-blocked"); },
    }, Date.UTC(2026, 7, 27, 13, 0, 12));
    expect(r.quotes).toBe(1);
    expect(readQuoteRow("ASTS")).toMatchObject({ price: 100, bid: null, ask: null });
  });

  it("공급원이 없으면(자격증명 미설정) 야후 호가를 쓰지 않고 비운다", async () => {
    await collectOnce({ ...base(), fetchOrderbooks: null }, Date.UTC(2026, 7, 27, 13, 0, 12));
    expect(readQuoteRow("ASTS")).toMatchObject({ price: 100, bid: null, ask: null });
  });
});
