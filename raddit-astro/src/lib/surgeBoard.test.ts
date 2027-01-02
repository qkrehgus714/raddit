import { describe, expect, it } from "vitest";
import { boardBasis, boardSurges } from "./surgeBoard";

const it_ = (ticker: string, level: string) => ({ ticker, level });
describe("첫 화면 급증 칸", () => {
  it("받은 순서대로 강·급증만 최대 다섯, 관찰로 채우지 않는다", () => {
    const b = boardSurges([it_("A", "strong"), it_("B", "surge"), it_("C", "watch")]);
    expect(b.top.map(x => x.ticker)).toEqual(["A", "B"]);
    expect([b.total, b.watch]).toEqual([2, 1]);
    expect(boardSurges(Array.from({ length: 7 }, (_, i) => it_(`T${i}`, "surge")))).toMatchObject({ total: 7, top: { length: 5 } });
    expect(boardSurges([])).toEqual({ top: [], total: 0, watch: 0 });
  });
  it("비교 대상을 출처와 기록 길이에 맞게 부른다", () => {
    expect(boardBasis("apewisdom", "7d")).toBe("usual");
    expect(boardBasis("apewisdom", "24h")).toBe("day");
    expect(boardBasis("tradestie", "7d")).toBe("tradestie");
  });
});
