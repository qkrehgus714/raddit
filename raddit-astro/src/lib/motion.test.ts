import { describe, expect, it } from "vitest";
import { flipDeltas, rollDir, rollSegments } from "./motion";

describe("rollSegments — 바뀐 숫자 자리만 굴린다", () => {
  it("같은 길이: 바뀐 자리만 from 을 가진다", () => {
    expect(rollSegments("2,981", "2,986")).toEqual([
      { ch: "2" }, { ch: "," }, { ch: "9" }, { ch: "8" }, { ch: "6", from: "1" },
    ]);
  });
  it("길이가 늘면 오른쪽 끝을 맞춘다 — 새로 생긴 앞자리는 굴리지 않는다", () => {
    expect(rollSegments("99", "100")).toEqual([{ ch: "1" }, { ch: "0", from: "9" }, { ch: "0", from: "9" }]);
  });
  it("숫자가 아닌 문자는 굴리지 않는다", () => {
    expect(rollSegments("×3.5", "×4.1")).toEqual([{ ch: "×" }, { ch: "4", from: "3" }, { ch: "." }, { ch: "1", from: "5" }]);
  });
  it("숫자 자리에 기호가 오면(± 전환) 그냥 바꾼다", () => {
    expect(rollSegments("-5", "+5")).toEqual([{ ch: "+" }, { ch: "5" }]);
  });
});

describe("rollDir — 굴리는 방향", () => {
  it("커지면 위로(1), 작아지면 아래로(-1)", () => {
    expect(rollDir("2,981", "2,986")).toBe(1);
    expect(rollDir("$12.40", "$9.80")).toBe(-1);
  });
  it("숫자가 아니면 위로", () => {
    expect(rollDir("–", "12")).toBe(1);
  });
});

describe("flipDeltas — FLIP 이동량", () => {
  it("자리가 바뀐 행만, 이전 위치 − 새 위치", () => {
    const before = new Map([["A", 0], ["B", 50], ["C", 100]]);
    const after = new Map([["A", 50], ["B", 0], ["C", 100]]);
    expect(flipDeltas(before, after)).toEqual([{ k: "A", dy: -50 }, { k: "B", dy: 50 }]);
  });
  it("새로 생긴 행·사라진 행은 움직이지 않는다", () => {
    expect(flipDeltas(new Map([["A", 0]]), new Map([["B", 10]]))).toEqual([]);
  });
  it("1px 미만은 무시하고, 화면을 크게 벗어나는 이동은 잘라 낸다", () => {
    const d = flipDeltas(new Map([["A", 0], ["B", 0]]), new Map([["A", 0.4], ["B", 5000]]), 800);
    expect(d).toEqual([{ k: "B", dy: -800 }]);
  });
});
