import { afterEach, describe, expect, it, vi } from "vitest";
import { etDay, kstDateTime, kstTime } from "./tz";

// DST 경계(2026-03-08, 2026-11-01 ET)와 ET 자정 앞뒤를 포함한 시각들
const INSTANTS = [
  Date.UTC(2026, 2, 8, 6, 59), Date.UTC(2026, 2, 8, 7, 1),
  Date.UTC(2026, 10, 1, 4, 59), Date.UTC(2026, 10, 1, 5, 1), Date.UTC(2026, 10, 1, 6, 1),
  Date.UTC(2026, 11, 9, 4, 59, 59), Date.UTC(2026, 11, 9, 5, 0, 0), Date.UTC(2026, 11, 31, 15, 0, 0),
  Date.UTC(2027, 0, 1, 0, 0, 0),
];

describe("tz — 캐시한 포맷터가 예전 호출마다 만들던 결과와 같다", () => {
  it("etDay = 미 동부 날짜 YYYY-MM-DD", () => {
    for (const ms of INSTANTS) {
      const old = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
      }).format(new Date(ms));
      expect(etDay(ms / 1000)).toBe(old);
    }
  });

  it("kstDateTime = toLocaleString('sv-SE', 서울)", () => {
    for (const ms of INSTANTS) {
      expect(kstDateTime(new Date(ms))).toBe(new Date(ms).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }));
    }
  });

  it("kstTime = toLocaleTimeString('en-GB', 서울, 24시간)", () => {
    for (const ms of INSTANTS) {
      expect(kstTime(new Date(ms))).toBe(
        new Date(ms).toLocaleTimeString("en-GB", { timeZone: "Asia/Seoul", hour12: false }),
      );
    }
  });
});

describe("tz — 호출마다 Intl.DateTimeFormat 을 만들지 않는다 (#172)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("반복 호출해도 생성자가 불리지 않는다", () => {
    // 포맷터 하나가 ICU 네이티브 메모리를 잡는다 — 신호 1회 계산에서 5천 개를 만들어 glibc 힙이 130MB 불었다
    // 옵션을 준 toLocale*String 도 매번 포맷터를 만든다 — 전역 생성자를 거치지 않으므로 따로 감시한다
    const ctor = vi.spyOn(Intl, "DateTimeFormat");
    const toLocale = [
      vi.spyOn(Date.prototype, "toLocaleString"),
      vi.spyOn(Date.prototype, "toLocaleTimeString"),
      vi.spyOn(Date.prototype, "toLocaleDateString"),
    ];
    for (let i = 0; i < 100; i++) {
      etDay(1_796_000_000 + i * 3600);
      kstDateTime(new Date());
      kstTime(new Date());
    }
    expect(ctor).not.toHaveBeenCalled();
    for (const s of toLocale) expect(s).not.toHaveBeenCalled();
  });
});
