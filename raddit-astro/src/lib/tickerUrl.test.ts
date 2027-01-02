import { describe, expect, it } from "vitest";
import { tickerFromUrl, urlWithTicker } from "./tickerUrl";
import { TICKER_RE } from "./respond";

describe("종목 주소", () => {
  it("소문자·$ 접두사도 받고, 서버가 거절할 값은 버린다", () => {
    expect(tickerFromUrl("https://x.test/?t=tsla")).toBe("TSLA");
    expect(tickerFromUrl("https://x.test/?t=$gme&lang=en")).toBe("GME");
    for (const tk of ["BRK-B", "BTC-USD", "005930.KS"]) {
      expect(tickerFromUrl(`https://x.test/?t=${tk}`)).toBe(tk);
      expect(TICKER_RE.test(tk)).toBe(true);
    }
    for (const bad of ["", "<script>", "TOOLONGTICKER1"]) expect(tickerFromUrl(`https://x.test/?t=${encodeURIComponent(bad)}`)).toBeNull();
    expect(tickerFromUrl("https://x.test/")).toBeNull();
  });
  it("다른 매개변수는 그대로", () => {
    expect(urlWithTicker("https://x.test/?lang=en", "XRX")).toBe("/?lang=en&t=XRX");
    expect(urlWithTicker("https://x.test/?lang=en&t=XRX#a", null)).toBe("/?lang=en#a");
  });
});
