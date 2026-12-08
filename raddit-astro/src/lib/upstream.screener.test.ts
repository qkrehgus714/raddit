import { describe, expect, it } from "vitest";
import { parseScreener, parseSparkCloses } from "./upstream";

describe("parseScreener — Yahoo 예정 스크리너 (D10)", () => {
  it("quotes[] 를 v7 quote 와 같은 SpikeQuote 로", () => {
    const m = parseScreener({ finance: { result: [{ quotes: [{
      symbol: "LAES", marketState: "POSTPOST", regularMarketPrice: 3.53, postMarketPrice: 3.5,
      regularMarketChangePercent: 17.27, averageDailyVolume10Day: 32_459_740, quoteType: "EQUITY", shortName: "SEALSQ Corp",
    }] }] } });
    expect(m.get("LAES")).toMatchObject({
      price: 3.53, ext_price: 3.5, day_change_pct: 17.27, avg_vol_10d: 32_459_740, quote_type: "EQUITY", name: "SEALSQ Corp",
    });
  });
  it("형식이 다르면 빈 Map", () => {
    expect(parseScreener({}).size).toBe(0);
    expect(parseScreener({ finance: { result: null } }).size).toBe(0);
  });
});

describe("parseSparkCloses — 일봉 종가 배치", () => {
  it("심볼별 (t, c) 목록, null 종가도 그대로 둔다", () => {
    const m = parseSparkCloses({ spark: { result: [
      { symbol: "QUBT", response: [{ timestamp: [1, 2, 3], indicators: { quote: [{ close: [4.37, 4.59, null] }] } }] },
      { symbol: "BAD", response: [] },
    ] } });
    expect(m.get("QUBT")).toEqual([{ t: 1, c: 4.37 }, { t: 2, c: 4.59 }, { t: 3, c: null }]);
    expect(m.has("BAD")).toBe(false);
  });
});
