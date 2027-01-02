import { describe, expect, it } from "vitest";
import { boundaryLabelLeft, withAlpha } from "./boundaryLine";

describe("boundaryLabelLeft — '← 추정 | 실측 →' 글자 위치 (D1)", () => {
  it("경계선 가운데에 놓는다", () => {
    expect(boundaryLabelLeft(300, 100, 800)).toBe(250);
  });
  it("오른쪽 끝 가까이면 차트 안으로 당긴다 (잘리지 않게)", () => {
    expect(boundaryLabelLeft(790, 100, 800)).toBe(800 - 100 - 4);
  });
  it("왼쪽 끝 가까이면 오른쪽으로 민다", () => {
    expect(boundaryLabelLeft(10, 100, 800)).toBe(4);
  });
});

describe("withAlpha — 보관소 추정선 투명도 (D1)", () => {
  it("#rrggbb 에 알파를 붙인다", () => {
    expect(withAlpha("#c08718", 0.4)).toBe("rgba(192,135,24,0.40)");
  });
  it("이미 알파가 있으면 곱한다", () => {
    expect(withAlpha("#c0871880", 0.5)).toBe("rgba(192,135,24,0.25)");
  });
  it("hex 가 아니면 그대로", () => {
    expect(withAlpha("red", 0.4)).toBe("red");
  });
});
