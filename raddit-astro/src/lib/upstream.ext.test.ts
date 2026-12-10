import { afterEach, describe, expect, it, vi } from "vitest";
import { attachBidAskBatch, parseExtQuote, type MentionItem, type YahooExtQuoteFields } from "./upstream";

type QuoteFixture = YahooExtQuoteFields & { symbol: string; bidSize?: number; askSize?: number };

/**
 * fc.yahoo.com(쿠키) → getcrumb → v7/quote 순서를 URL로 분기하는 fetch 스텁.
 * quoteStatuses 를 주면 n 번째 v7/quote 호출이 그 상태 코드로 응답한다(없으면 200). 호출 수를 돌려준다.
 */
function stubYahoo(quoteResult: QuoteFixture[], quoteStatuses: number[] = []): { quoteCalls: () => number } {
  let calls = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("fc.yahoo.com")) {
      return new Response("", { headers: { "set-cookie": "A1=x; Path=/" } });
    }
    if (url.includes("getcrumb")) return new Response("crumb123");
    const status = quoteStatuses[calls++] ?? 200;
    if (status !== 200) return new Response("", { status });
    return new Response(JSON.stringify({ quoteResponse: { result: quoteResult } }));
  });
  return { quoteCalls: () => calls };
}

function itemWithQuote(ticker: string, price: number): MentionItem {
  return {
    rank: 1, ticker, mentions: 10, upvotes: 5,
    quote: { price, day_change_pct: 0, volume: null },
  };
}

describe("parseExtQuote", () => {
  it("프리마켓: preMarket 가격·등락률을 채운다", () => {
    const q = parseExtQuote({
      marketState: "PRE", regularMarketPrice: 3.0,
      preMarketPrice: 3.4, preMarketChangePercent: 13.3333,
    });
    expect(q).toEqual({ market_state: "PRE", ext_price: 3.4, ext_change_pct: 13.3333 });
  });

  it("애프터(POST·POSTPOST·CLOSED): postMarket 가격·등락률을 채운다", () => {
    for (const state of ["POST", "POSTPOST", "CLOSED"]) {
      const q = parseExtQuote({
        marketState: state, regularMarketPrice: 307.44,
        postMarketPrice: 306.86, postMarketChangePercent: -0.18866025,
      });
      expect(q.ext_price).toBe(306.86);
      expect(q.ext_change_pct).toBe(-0.1887);
    }
  });

  it("정규장: 응답에 장외 필드가 남아 있어도 무시한다", () => {
    const q = parseExtQuote({
      marketState: "REGULAR", regularMarketPrice: 3.21,
      preMarketPrice: 3.05, preMarketChangePercent: -5,
      postMarketPrice: 3.3, postMarketChangePercent: 2.8,
    });
    expect(q).toEqual({ market_state: "REGULAR", ext_price: null, ext_change_pct: null });
  });

  it("등락률 필드가 없으면 정규장 종가 대비로 계산한다", () => {
    const q = parseExtQuote({ marketState: "PRE", regularMarketPrice: 2.0, preMarketPrice: 2.5 });
    expect(q.ext_change_pct).toBe(25);
  });

  it("장외가가 없으면 등락률도 null (세션만 유지)", () => {
    expect(parseExtQuote({ marketState: "PRE", regularMarketPrice: 2.0 }))
      .toEqual({ market_state: "PRE", ext_price: null, ext_change_pct: null });
  });

  it("야간(OVERNIGHT): overnightMarket 가격·등락률을 채운다 (실측 2026-12-10 BULL)", () => {
    const q = parseExtQuote({
      marketState: "OVERNIGHT", regularMarketPrice: 3.98,
      overnightMarketPrice: 3.94, overnightMarketChangePercent: -1.0050242,
    });
    expect(q).toEqual({ market_state: "OVERNIGHT", ext_price: 3.94, ext_change_pct: -1.005 });
  });

  it("야간: 지난 애프터 가격이 남아 있어도 쓰지 않는다 — 세션이 다른 가격을 섞지 않는다", () => {
    const q = parseExtQuote({
      marketState: "OVERNIGHT", regularMarketPrice: 3.98,
      postMarketPrice: 4.1, postMarketChangePercent: 3.01,
    });
    expect(q).toEqual({ market_state: "OVERNIGHT", ext_price: null, ext_change_pct: null });
  });

  it("야간: 등락률 필드가 없으면 정규장 종가 대비로 계산한다", () => {
    const q = parseExtQuote({ marketState: "OVERNIGHT", regularMarketPrice: 2.0, overnightMarketPrice: 2.2 });
    expect(q.ext_change_pct).toBe(10);
  });

  it("필드 결손은 전부 null", () => {
    expect(parseExtQuote({})).toEqual({ market_state: null, ext_price: null, ext_change_pct: null });
  });
});

describe("attachBidAskBatch 장외 시세 부착", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("프리마켓 응답이면 quote에 장외 가격·등락률·세션을 채운다", async () => {
    stubYahoo([{
      symbol: "TSLA", bidSize: 3, askSize: 1,
      marketState: "PRE", regularMarketPrice: 307.44,
      preMarketPrice: 320.0, preMarketChangePercent: 4.0921,
    }]);
    const items = [itemWithQuote("TSLA", 307.44)];

    await attachBidAskBatch(items);

    expect(items[0].quote).toMatchObject({
      market_state: "PRE", ext_price: 320, ext_change_pct: 4.0921,
    });
    // 기존 호가잔량 부착은 그대로 동작
    expect(items[0].buy_ratio_pct).toBe(75);
  });

  it("야간 응답이면 quote에 야간 가격·등락률·세션을 채운다", async () => {
    stubYahoo([{
      symbol: "LAES", bidSize: 2, askSize: 2,
      marketState: "OVERNIGHT", regularMarketPrice: 3.06,
      overnightMarketPrice: 3.76, overnightMarketChangePercent: 22.87582,
    }]);
    const items = [itemWithQuote("LAES", 3.06)];

    await attachBidAskBatch(items);

    expect(items[0].quote).toMatchObject({ market_state: "OVERNIGHT", ext_price: 3.76, ext_change_pct: 22.8758 });
  });

  it("정규장 응답이면 장외 필드를 채우지 않는다", async () => {
    stubYahoo([{ symbol: "TSLA", bidSize: 1, askSize: 1, marketState: "REGULAR", regularMarketPrice: 307.44 }]);
    const items = [itemWithQuote("TSLA", 307.44)];

    await attachBidAskBatch(items);

    expect(items[0].quote).toMatchObject({ market_state: "REGULAR", ext_price: null, ext_change_pct: null });
  });

  it("crumb 만료(401) 후 재시도에 성공하면 장외 시세도 부착한다", async () => {
    const stub = stubYahoo([{
      symbol: "TSLA", bidSize: 1, askSize: 1,
      marketState: "POST", regularMarketPrice: 307.44,
      postMarketPrice: 306.86, postMarketChangePercent: -0.18866025,
    }], [401]);
    const items = [itemWithQuote("TSLA", 307.44)];

    await attachBidAskBatch(items);

    expect(stub.quoteCalls()).toBe(2); // 401 한 번 + 재시도 한 번
    expect(items[0].quote).toMatchObject({ market_state: "POST", ext_price: 306.86, ext_change_pct: -0.1887 });
  });

  it("spark 실패로 quote가 없는 종목은 건너뛴다", async () => {
    stubYahoo([{ symbol: "TSLA", bidSize: 3, askSize: 1, marketState: "PRE", preMarketPrice: 320 }]);
    const items: MentionItem[] = [{ rank: 1, ticker: "TSLA", mentions: 10, upvotes: 5 }];

    await attachBidAskBatch(items);

    expect(items[0].quote).toBeUndefined();
    expect(items[0].buy_ratio_pct).toBe(75);
  });
});
