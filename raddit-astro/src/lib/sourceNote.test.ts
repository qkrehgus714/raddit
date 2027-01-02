import { describe, expect, it } from "vitest";
import { rankMove } from "./hype";
import { sourceNote } from "./sourceNote";

const T = Date.UTC(2027, 0, 12, 3) / 1000; // 한국 1월 12일 12시
describe("sourceNote — 언급 수의 출처 안내", () => {
  it("평소에는 아무 말도 하지 않는다 (옛 응답처럼 출처가 없어도)", () => {
    expect(sourceNote("ko", { id: "apewisdom", reason: null, since: null, updated: null })).toBeNull();
    expect(sourceNote("ko", undefined)).toBeNull();
  });
  it("다른 출처면 이름·링크·세는 방식이 다르다는 것을 밝힌다", () => {
    const ko = sourceNote("ko", { id: "tradestie", reason: "error", since: null, updated: null })!;
    expect(ko.href).toBe("https://tradestie.com/");
    expect(ko.text).toContain("월스트리트베츠");
    expect(ko.text).toContain("오늘");
    expect(sourceNote("en", { id: "tradestie", reason: "error", since: null, updated: null })!.text).toContain("r/wallstreetbets");
  });
  it("마지막으로 값이 바뀐 시각을 알면 함께 적는다", () => {
    expect(sourceNote("ko", { id: "tradestie", reason: "error", since: null, updated: T })!.text).toContain("1월 12일 12:00");
  });
  it("대신할 출처가 없으면 언제부터 그대로인지 말한다", () => {
    const n = sourceNote("ko", { id: "apewisdom", reason: "frozen", since: T, updated: null })!;
    expect(n.text).toContain("1월 12일 12:00");
    expect(n.href).toBeNull();
  });
});
describe("rankMove — 하루 전 값을 주지 않는 출처", () => {
  it("모르는 것을 NEW 로 쓰지 않는다", () => {
    expect(rankMove({ ticker: "SPY", rank: 1, mentions: 3, noPrev: true })).toEqual({ cls: "flat", txt: "–" });
  });
});
