import { describe, expect, it } from "vitest";
import { analyze, rsiSeries, type Point } from "./indicators";

/** 결정적 의사난수 종가 — 오르내림이 섞여야 단순 평균과 Wilder 평활이 갈린다. */
function closes(n: number): number[] {
  let x = 7, p = 10;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    p = Math.max(0.5, p * (1 + ((x / 2147483648) - 0.48) * 0.08));
    out.push(Math.round(p * 100) / 100);
  }
  return out;
}

describe("요약 RSI = 차트 RSI (감사 C-1)", () => {
  it("analyze 의 rsi14 는 차트가 그리는 Wilder RSI 마지막 값과 같다", () => {
    const c = closes(250);
    const pts: Point[] = c.map((v, i) => ({ t: i * 86400, o: v, h: v, l: v, c: v, v: 1000 }));
    const a = analyze(pts, {});
    const series = rsiSeries(c);
    expect(a.indicators.rsi14).toBeCloseTo(series[series.length - 1]!, 9);
  });

  it("데이터가 RSI 기간보다 짧으면 null", () => {
    const c = closes(10);
    const pts: Point[] = c.map((v, i) => ({ t: i * 86400, o: v, h: v, l: v, c: v, v: 1000 }));
    expect(analyze(pts, {}).indicators.rsi14 ?? null).toBeNull();
  });
});
