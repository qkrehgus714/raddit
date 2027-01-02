import { describe, expect, it } from "vitest";
import { filterSummary, scopeText } from "./filterSummary";

const base = { market: "stocks", sub: null as string | null, price: "5", cryptoPrice: "0", theme: "all" };

describe("filterSummary — 휴대폰 필터 버튼 글자 (감사 D3)", () => {
  it("기본값은 가격 필터만", () => {
    expect(filterSummary("ko", base)).toBe("필터 · $5 미만");
    expect(filterSummary("en", base)).toBe("Filters · Under $5");
  });
  it("아무 필터도 없으면 전체", () => {
    expect(filterSummary("ko", { ...base, price: "0" })).toBe("필터 · 전체");
  });
  it("서브레딧·테마를 고르면 덧붙인다", () => {
    expect(filterSummary("ko", { ...base, sub: "r/pennystocks", theme: "AI" })).toBe("필터 · $5 미만 · r/pennystocks · AI");
  });
  it("크립토는 시장 이름과 크립토 가격 필터", () => {
    expect(filterSummary("ko", { ...base, market: "crypto", cryptoPrice: "1" })).toBe("필터 · 크립토 · $1 미만");
  });
});

describe("scopeText — 맨 위 숫자가 무엇의 합인지 (점검 D5)", () => {
  it("가격 필터와 종목 수", () => {
    expect(scopeText("ko", { market: "stocks", maxPrice: 5, n: 8 })).toBe("$5 미만 8종목");
    expect(scopeText("en", { market: "stocks", maxPrice: 5, n: 8 })).toBe("8 stocks under $5");
  });
  it("종목 수 없이", () => {
    expect(scopeText("ko", { market: "stocks", maxPrice: 5 })).toBe("$5 미만");
    expect(scopeText("en", { market: "stocks", maxPrice: 5 })).toBe("under $5");
  });
  it("필터가 없으면 '목록'", () => {
    expect(scopeText("ko", { market: "stocks", maxPrice: 0, n: 30 })).toBe("목록 30종목");
    expect(scopeText("ko", { market: "crypto", maxPrice: 5 })).toBe("목록");
    expect(scopeText("en", { market: "stocks", maxPrice: 0 })).toBe("the list");
  });
});
