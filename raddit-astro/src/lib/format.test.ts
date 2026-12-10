import { describe, expect, it } from "vitest";
import { decodeEntities, extSessionLabel, fmtPrice, fmtVol } from "./format";

describe("fmtVol — 거래량은 달러가 아니라 주식 수 약식", () => {
  it("9191500 → 9.2M (상세 차트 거래량 축이 $9191500.00 으로 나오던 문제)", () => {
    expect(fmtVol(9191500)).toBe("9.2M");
  });
  it("K·B 단위와 null", () => {
    expect(fmtVol(55_800)).toBe("55.8K");
    expect(fmtVol(2_300_000_000)).toBe("2.3B");
    expect(fmtVol(999)).toBe("999");
    expect(fmtVol(null)).toBe("-");
  });
});

describe("fmtPrice", () => {
  it("1달러 미만은 소수 3자리", () => {
    expect(fmtPrice(0.4201)).toBe("$0.420");
    expect(fmtPrice(96.123)).toBe("$96.12");
  });
});

describe("decodeEntities", () => {
  it("&amp; 가 그대로 보이지 않는다", () => {
    expect(decodeEntities("Trump Media &amp; Technology Group")).toBe("Trump Media & Technology Group");
  });
  it("&amp;lt; 같은 이중 이스케이프는 한 번만 푼다", () => {
    expect(decodeEntities("A &amp;lt; B")).toBe("A &lt; B");
  });
  it("작은따옴표·undefined", () => {
    expect(decodeEntities("Macy&#39;s")).toBe("Macy's");
    expect(decodeEntities(undefined)).toBeUndefined();
  });
});

describe("extSessionLabel — 장외 등락 배지 라벨", () => {
  it("야후 marketState 를 세션 라벨로 바꾼다", () => {
    expect(extSessionLabel("PRE")).toBe("프리");
    expect(extSessionLabel("POST")).toBe("애프터");
    expect(extSessionLabel("POSTPOST")).toBe("애프터");
    expect(extSessionLabel("CLOSED")).toBe("애프터");
    expect(extSessionLabel("OVERNIGHT")).toBe("야간");
  });
  it("정규장·미확인 세션은 null — 배지를 그리지 않는다", () => {
    expect(extSessionLabel("REGULAR")).toBeNull();
    expect(extSessionLabel("PREPRE")).toBeNull();
    expect(extSessionLabel(null)).toBeNull();
    expect(extSessionLabel(undefined)).toBeNull();
  });
});
