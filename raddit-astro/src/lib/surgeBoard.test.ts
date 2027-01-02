import { describe, expect, it } from "vitest";
import { tickerFlags } from "./signals";
import { boardBasis, boardSurges } from "./surgeBoard";

const it_ = (ticker: string, level: string) => ({ ticker, level, flags: tickerFlags(ticker, { quoteType: null, mentions: 20, accel: null }) });
describe("첫 화면 급증 칸", () => {
  it("받은 순서대로 강·급증만 최대 다섯, 관찰로 채우지 않는다", () => {
    const b = boardSurges([it_("A", "strong"), it_("B", "surge"), it_("C", "watch")]);
    expect(b.top.map(x => x.ticker)).toEqual(["A", "B"]);
    expect([b.total, b.watch]).toEqual([2, 1]);
    expect(boardSurges(Array.from({ length: 7 }, (_, i) => it_(`T${i}`, "surge")))).toMatchObject({ total: 7, top: { length: 5 } });
    expect(boardSurges([])).toEqual({ top: [], total: 0, words: 0, watch: 0 });
  });
  it("단어 티커 급증은 빼고 몇 개인지 센다", () => {
    const b = boardSurges([it_("JD", "strong"), it_("EU", "surge"), it_("TSLA", "surge"), it_("IT", "watch")]);
    expect(b.top.map(x => x.ticker)).toEqual(["JD", "TSLA"]);
    expect([b.total, b.words, b.watch]).toEqual([2, 1, 1]);
  });
  it("단어 티커만 급증하면 칸은 비어도 급증이 있었다는 것을 안다", () => {
    expect(boardSurges([it_("EU", "surge"), it_("AI", "surge")])).toEqual({ top: [], total: 0, words: 2, watch: 0 });
  });
  it("단어 티커를 거른 뒤에 다섯을 고른다", () => {
    const b = boardSurges(["EU", "A1", "IT", "A2", "A3", "AI", "A4", "A5", "A6"].map(tk => it_(tk, "surge")));
    expect(b.top.map(x => x.ticker)).toEqual(["A1", "A2", "A3", "A4", "A5"]);
    expect([b.total, b.words]).toEqual([6, 3]);
  });
  it("비교 대상을 출처와 기록 길이에 맞게 부른다", () => {
    expect(boardBasis("apewisdom", "7d")).toBe("usual");
    expect(boardBasis("apewisdom", "24h")).toBe("day");
    expect(boardBasis("tradestie", "7d")).toBe("tradestie");
  });
});
