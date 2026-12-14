import { describe, expect, it } from "vitest";
import { filterSummary } from "./filterSummary";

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
