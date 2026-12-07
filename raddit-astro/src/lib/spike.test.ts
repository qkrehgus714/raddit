import { describe, expect, it } from "vitest";
import { isMarketWindow, isTradingDay, marketSession } from "./spike";

describe("marketSession — 23/5 세션 구분 (2026-12-06 Nasdaq 야간 세션 개시)", () => {
  // 2026-12-06 은 일요일, EST(UTC-5). ET = UTC - 5h.
  const at = (iso: string) => marketSession(new Date(iso));
  it("일요일 낮은 휴장", () => expect(at("2026-12-06T20:00:00Z")).toBe("closed")); // 일 15:00
  it("일요일 21:00 부터 야간", () => expect(at("2026-12-07T02:00:00Z")).toBe("overnight")); // 일 21:00
  it("월요일 새벽(00:30)도 야간", () => expect(at("2026-12-07T05:30:00Z")).toBe("overnight"));
  it("04:00 프리", () => expect(at("2026-12-07T09:00:00Z")).toBe("pre"));
  it("09:30 정규", () => expect(at("2026-12-07T14:30:00Z")).toBe("regular"));
  it("16:00 애프터", () => expect(at("2026-12-07T21:00:00Z")).toBe("post"));
  it("20:00–21:00 점검 휴지", () => expect(at("2026-12-08T01:30:00Z")).toBe("closed")); // 월 20:30
  it("평일 21:00 야간 재개", () => expect(at("2026-12-08T02:00:00Z")).toBe("overnight")); // 월 21:00
  it("금요일 20:00 이후는 야간 없음", () => expect(at("2026-12-12T02:30:00Z")).toBe("closed")); // 금 21:30
  it("토요일은 휴장", () => expect(at("2026-12-12T15:00:00Z")).toBe("closed"));
  it("서머타임(EDT)도 ET 벽시계 기준", () => expect(at("2026-07-16T01:00:00Z")).toBe("overnight")); // 수 21:00 EDT
});

describe("휴장일·조기폐장 달력 (N6)", () => {
  // 2026-12-25(금) 성탄절 휴장, 2026-12-24(목) 13:00 조기폐장. 12월은 EST(UTC-5).
  const at = (iso: string) => marketSession(new Date(iso));
  it("휴장일 낮은 휴장", () => expect(at("2026-12-25T15:00:00Z")).toBe("closed")); // 금 10:00
  it("휴장일 새벽 야간 세션도 없다 (휴장일 몫)", () => expect(at("2026-12-25T06:00:00Z")).toBe("closed")); // 금 01:00
  it("휴장 전날 21:00 야간 세션 없음 (휴장일 몫)", () => expect(at("2026-12-25T02:30:00Z")).toBe("closed")); // 목 21:30
  it("조기폐장일 13:00 부터 애프터", () => expect(at("2026-12-24T18:30:00Z")).toBe("post")); // 목 13:30
  it("조기폐장일 12:00 은 정규", () => expect(at("2026-12-24T17:00:00Z")).toBe("regular"));
  it("조기폐장일 애프터는 17:00 까지", () => expect(at("2026-12-24T22:30:00Z")).toBe("closed")); // 목 17:30
  // 2027-01-18(월) MLK 휴장: 일 21:00 은 월요일 몫이라 없음, 월 21:00 은 화요일 몫이라 있음
  it("월요일 휴장: 일요일 밤 야간 없음", () => expect(at("2027-01-18T02:30:00Z")).toBe("closed")); // 일 21:30
  it("월요일 휴장: 월요일 21:00 야간 재개", () => expect(at("2027-01-19T02:30:00Z")).toBe("overnight")); // 월 21:30
  it("평소 금요일 정규장은 그대로", () => expect(at("2026-12-18T15:00:00Z")).toBe("regular"));
  it("isMarketWindow: 휴장일 false", () => expect(isMarketWindow(new Date("2026-12-25T15:00:00Z"))).toBe(false));
  it("isMarketWindow: 조기폐장일 17:00 이후 false", () =>
    expect(isMarketWindow(new Date("2026-12-24T22:30:00Z"))).toBe(false));
  it("isMarketWindow: 조기폐장일 16:30 true", () =>
    expect(isMarketWindow(new Date("2026-12-24T21:30:00Z"))).toBe(true));
  it("isTradingDay", () => {
    expect(isTradingDay("2026-12-25")).toBe(false);
    expect(isTradingDay("2026-12-26")).toBe(false); // 토
    expect(isTradingDay("2026-12-28")).toBe(true);
    expect(isTradingDay("2027-07-05")).toBe(false); // 독립기념일 대체
  });
});

describe("isMarketWindow", () => {
  // ET 기준 검증 — Date는 UTC로 만든다. 2026-07-15는 수요일, EDT(UTC-4).
  it("평일 정규장(ET 10:00)은 true", () => {
    expect(isMarketWindow(new Date("2026-07-15T14:00:00Z"))).toBe(true);
  });
  it("평일 프리마켓(ET 4:30)은 true", () => {
    expect(isMarketWindow(new Date("2026-07-15T08:30:00Z"))).toBe(true);
  });
  it("평일 새벽(ET 3:00)은 false", () => {
    expect(isMarketWindow(new Date("2026-07-15T07:00:00Z"))).toBe(false);
  });
  it("평일 애프터 종료 후(ET 20:30)은 false", () => {
    expect(isMarketWindow(new Date("2026-07-16T00:30:00Z"))).toBe(false);
  });
  it("토요일(ET)은 false", () => {
    expect(isMarketWindow(new Date("2026-07-18T14:00:00Z"))).toBe(false);
  });
});
