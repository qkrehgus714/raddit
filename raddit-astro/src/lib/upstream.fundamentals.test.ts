import { describe, expect, it } from "vitest";
import { financialsFromFacts } from "./upstream";

const fact = (val: number, start: string | null, end: string, fp: string) =>
  ({ val, end, fp, form: fp === "FY" ? "10-K" : "10-Q", ...(start ? { start } : {}) });
const cf = (tags: Record<string, { unit: string; facts: any[] }>) => ({
  facts: { "us-gaap": Object.fromEntries(Object.entries(tags).map(([t, v]) => [t, { units: { [v.unit]: v.facts } }])) },
});

describe("financialsFromFacts — 재무 수치의 실제 기간 (감사 B-4: 'TTM' 라벨 오류)", () => {
  it("연간(FY) 값은 결산월과 함께 '연간'으로 표시한다 — TTM 이 아니다", () => {
    const f = financialsFromFacts(cf({
      Revenues: { unit: "USD", facts: [
        fact(100, "2024-01-01", "2024-12-31", "FY"),
        fact(120, "2025-01-01", "2025-12-31", "FY"),
        fact(40, "2026-07-01", "2026-09-30", "Q3"),
      ] },
    }))!;
    expect(f.revenues_ttm).toBe(120);
    expect(f.periods.revenues).toBe("연간 · 2025-12 결산");
  });

  it("연간 값이 없어 분기값을 쓰면 몇 개월치인지 밝힌다", () => {
    const f = financialsFromFacts(cf({
      NetIncomeLoss: { unit: "USD", facts: [fact(-5, "2026-07-01", "2026-09-30", "Q3")] },
    }))!;
    expect(f.net_income_ttm).toBe(-5);
    expect(f.periods.net_income).toBe("3개월 · ~2026-09");
  });

  it("52·53주 회계 분기(달 중간 시작·끝)도 3개월로 센다", () => {
    for (const [start, end] of [["2026-06-28", "2026-09-26"], ["2026-07-28", "2026-10-26"], ["2025-12-28", "2026-03-28"]]) {
      const f = financialsFromFacts(cf({
        NetIncomeLoss: { unit: "USD", facts: [fact(1, start, end, "Q3")] },
      }))!;
      expect(f.periods.net_income).toBe(`3개월 · ~${end.slice(0, 7)}`);
    }
  });

  it("반기(약 26주)는 6개월, 9개월 누적은 9개월", () => {
    const six = financialsFromFacts(cf({ NetIncomeLoss: { unit: "USD", facts: [fact(1, "2026-03-29", "2026-09-26", "Q2")] } }))!;
    expect(six.periods.net_income).toBe("6개월 · ~2026-09");
    const nine = financialsFromFacts(cf({ NetIncomeLoss: { unit: "USD", facts: [fact(1, "2026-01-01", "2026-09-30", "Q3")] } }))!;
    expect(nine.periods.net_income).toBe("9개월 · ~2026-09");
  });

  it("값이 없으면 기간도 null", () => {
    const f = financialsFromFacts(cf({ Assets: { unit: "USD", facts: [fact(9, null, "2026-09-30", "Q3")] } }))!;
    expect(f.periods.revenues).toBeNull();
    expect(f.total_assets).toBe(9);
  });

  it("아무 사실도 없으면 null", () => {
    expect(financialsFromFacts({ facts: {} })).toBeNull();
  });
});
