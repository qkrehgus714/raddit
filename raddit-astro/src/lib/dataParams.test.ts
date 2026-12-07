import { describe, expect, it } from "vitest";
import { parseDataParams } from "./dataParams";

const p = (qs: string) => parseDataParams(new URLSearchParams(qs));

describe("parseDataParams — /api/data 파라미터 허용 목록 (감사 B-1)", () => {
  it("기본값: 주식 전체, $5 미만, 언급 2 이상", () => {
    expect(p("")).toEqual({ ok: true, market: "stocks", filter: "all-stocks", maxPrice: 5, minMentions: 2 });
  });

  it("화면이 보내는 조합은 모두 통과", () => {
    for (const f of ["all-stocks", "wallstreetbets", "pennystocks", "stocks", "investing", "shortsqueeze"]) {
      for (const mp of ["5", "1", "0"]) expect(p(`filter=${f}&max_price=${mp}&min_mentions=2`).ok).toBe(true);
    }
    for (const f of ["all-crypto", "CryptoCurrency", "Bitcoin", "CryptoMoonShots", "ethtrader"]) {
      for (const mp of ["0", "1", "0.01"]) {
        expect(p(`market=crypto&filter=${f}&max_price=${mp}&min_mentions=1`).ok).toBe(true);
      }
    }
  });

  it("목록 밖 가격·언급 값은 거절 — 값마다 캐시 키가 새로 생겨 업스트림 호출이 늘어난다", () => {
    expect(p("max_price=4.99").ok).toBe(false);
    expect(p("max_price=1e9").ok).toBe(false);
    expect(p("min_mentions=3").ok).toBe(false);
    expect(p("min_mentions=0").ok).toBe(false);
  });

  it("목록 밖 필터는 거절 (형식만 맞는 임의 이름도)", () => {
    expect(p("filter=foo-bar").ok).toBe(false);
    expect(p("filter=all-crypto").ok).toBe(false);          // 주식 시장에 크립토 필터
    expect(p("market=crypto&filter=wallstreetbets").ok).toBe(false);
  });

  it("같은 값의 다른 표기는 같은 정규값으로 (5 / 5.0 / 05)", () => {
    for (const v of ["5", "5.0", "05"]) expect(p(`max_price=${v}`)).toMatchObject({ ok: true, maxPrice: 5 });
  });
});
