import { describe, expect, it } from "vitest";
import { WORD_TICKERS } from "./wordTickers";
import { SIGNAL } from "./signals";

describe("단어형 티커 목록 (B3)", () => {
  it("신호 판정과 화면 꼬리표가 같은 목록을 쓴다", () => {
    expect(SIGNAL.WORD_TICKERS).toBe(WORD_TICKERS);
  });

  it("대시보드에서 따로 걸러 내던 약어(API·IQ·EU)와 실측 상위 약어(DTE·AAA)를 포함한다", () => {
    for (const t of ["API", "IQ", "EU", "DTE", "AAA", "IT", "NOW"]) expect(WORD_TICKERS.has(t)).toBe(true);
  });

  it("실제 종목 이야기가 대부분인 티커는 넣지 않는다", () => {
    for (const t of ["MU", "CAT", "RR", "NVDA"]) expect(WORD_TICKERS.has(t)).toBe(false);
  });
});
