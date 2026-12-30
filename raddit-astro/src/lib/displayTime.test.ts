import { describe, expect, it } from "vitest";
import { chartTz, fromKst, hmsLabel, timeLabel, tzLabel } from "./displayTime";

const WINTER = Date.UTC(2026, 11, 30, 2, 30, 8) / 1000; // 11:30:08 KST = 전날 21:30:08 ET
const SUMMER = Date.UTC(2026, 6, 1, 13, 30, 0) / 1000;  // 22:30 KST = 09:30 ET(서머타임)

describe("화면 시간대 — KO 는 KST, EN 은 ET", () => {
  it("시각과 요일이 그 시간대의 날짜를 따른다", () => {
    expect(timeLabel(WINTER, "ko")).toEqual({ day: "12/30 (수)", hm: "11:30" });
    expect(timeLabel(WINTER, "en")).toEqual({ day: "12/29 (Tue)", hm: "21:30" });
    expect(hmsLabel(WINTER, "en")).toBe("21:30:08");
    expect(tzLabel("en")).toBe("ET");
  });
  it("서머타임과 자정", () => {
    expect(timeLabel(SUMMER, "en").hm).toBe("09:30");
    expect(hmsLabel(Date.UTC(2026, 11, 30, 5) / 1000, "en")).toBe("00:00:00");
  });
  it("서버의 한국 시각 문자열을 옮긴다", () => {
    expect(fromKst("2026-12-30 11:28:57", "en")).toBe("2026-12-29 21:28:57");
    expect(fromKst("11:28:57", "en", WINTER * 1000)).toBe("21:28:57");
    expect(fromKst("2026-12-30 11:28:57", "ko")).toBe("2026-12-30 11:28:57");
    expect(fromKst("??", "en")).toBe("??");
  });
  it("일봉 날짜: 자정 UTC 크립토 봉이 하루 밀리지 않는다", () => {
    const day = (tz: string, ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: tz, day: "numeric" }).format(ms);
    expect(day(chartTz("en", "day"), Date.UTC(2026, 11, 30))).toBe("30");
    expect(day(chartTz("en", "day"), Date.UTC(2026, 11, 30, 14, 30))).toBe("30");
    expect(chartTz("en", "min")).toBe("America/New_York");
    expect(chartTz("ko", "day")).toBe("Asia/Seoul");
  });
});
