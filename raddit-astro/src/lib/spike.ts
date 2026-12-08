/**
 * 미국 장시간·세션 판단과 뉴스 조회 — 언급 급증 신호(signals.ts)가 쓴다.
 *
 * 예전 '뉴스 선행 급등 탐지'(#74, 90초 폴러 + /api/alerts)는 신호 탭(#128)으로 통합된 뒤 화면에서
 * 쓰지 않아 제거했다(S6). 급등 판정이 지켜보던 언급 상위 120종목은 신호 탭 '레딧 밖 급등'
 * 모집단에 그대로 들어간다.
 */

import * as up from "./upstream";

export const SPIKE = {
  NEWS_FRESH_SEC: 12 * 3600, // "뉴스 있음" 판단 기준(최근 12시간)
  WATCH_MAX: 120,            // '레딧 밖 급등' 모집단에 넣는 언급 상위 종목 수
} as const;

/**
 * 미국 증시 휴장일·조기폐장일 (ET 날짜). 출처: NYSE Group 2026–2028 휴장 달력 발표
 * (ir.theice.com, 2025-11) · nyse.com/trade/hours-calendars. Nasdaq 도 같은 날 쉰다.
 * **2028 이후는 비어 있다 — 매년 말 다음 해 것을 추가할 것.** 목록에 없으면 평일로 본다.
 */
export const US_MARKET_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19",
  "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  // 2027
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18",
  "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);
/** 13:00 ET 조기폐장 — 애프터는 17:00 에 끝난다. */
export const US_EARLY_CLOSES: ReadonlySet<string> = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);

const ET_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23",
});

/** ET 벽시계: 날짜(YYYY-MM-DD)·분(0~1439). DST 는 타임존이 흡수. */
function etClock(now: Date): { date: string; min: number } {
  const parts = ET_FMT.formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, min: Number(get("hour")) * 60 + Number(get("minute")) };
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** ET 날짜가 거래일인지 (주말·휴장일 아님). */
export function isTradingDay(date: string): boolean {
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  return wd !== 0 && wd !== 6 && !US_MARKET_HOLIDAYS.has(date);
}

/** 거래일의 정규장 마감·애프터 마감 (분). 조기폐장일은 13:00·17:00. */
function closeTimes(date: string): { regularEnd: number; postEnd: number } {
  return US_EARLY_CLOSES.has(date)
    ? { regularEnd: 13 * 60, postEnd: 17 * 60 }
    : { regularEnd: 16 * 60, postEnd: 20 * 60 };
}

/** 미 동부시간 기준 거래일 4:00~애프터 마감(보통 20:00, 조기폐장일 17:00). 휴장일은 false. */
export function isMarketWindow(now: Date = new Date()): boolean {
  const { date, min } = etClock(now);
  return isTradingDay(date) && min >= 4 * 60 && min < closeTimes(date).postEnd;
}

export type MarketSession = "overnight" | "pre" | "regular" | "post" | "closed";

/**
 * 미 동부시간 벽시계 기준 세션 (23/5 거래, 2026-12-06 Nasdaq·NYSE Arca 개시).
 *
 * 야간 21:00–04:00 · 프리 04:00–09:30 · 정규 09:30–16:00 · 애프터 16:00–20:00 · 20:00–21:00 점검 휴지.
 * 야간 세션은 **다음 거래일 몫**이다: D일 21:00~D+1일 04:00 은 D+1일이 거래일일 때만 열린다.
 * 그래서 일요일 21:00 은 월요일 몫(열림), 금요일 21:00 은 토요일 몫(닫힘), 휴장 전날 밤은
 * 닫히고 휴장일 21:00 은 다음 거래일 몫이라 열린다(Nasdaq FAQ 예: 월요일 휴장이면 월 21:00 재개).
 * 조기폐장일은 정규 13:00·애프터 17:00 에 끝난다.
 */
export function marketSession(now: Date = new Date()): MarketSession {
  const { date, min } = etClock(now);
  if (min < 4 * 60) return isTradingDay(date) ? "overnight" : "closed";
  if (min >= 21 * 60) return isTradingDay(addDays(date, 1)) ? "overnight" : "closed";
  if (!isTradingDay(date)) return "closed";
  const { regularEnd, postEnd } = closeTimes(date);
  if (min < 9 * 60 + 30) return "pre";
  if (min < regularEnd) return "regular";
  if (min < postEnd) return "post";
  return "closed";
}

/** epoch sec → 미 동부 날짜(YYYY-MM-DD). 거래일 경계는 UTC 가 아니라 ET 자정이다. */
export function etDay(epochSec: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(epochSec * 1000));
}

/** 뉴스 유무 — 실패는 unknown ("없음"으로 단정하지 않는다, 스펙 참조). 신호(#128)도 같이 쓴다. */
export async function checkNews(
  ticker: string, freshSec: number = SPIKE.NEWS_FRESH_SEC,
): Promise<{ news: "none" | "recent" | "unknown"; news_title: string | null; news_url: string | null }> {
  try {
    const items = await up.fetchNews(ticker);
    const cutoff = Date.now() / 1000 - freshSec;
    const fresh = items
      .filter(n => n.ts != null && n.ts >= cutoff)
      .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
    return fresh.length
      ? { news: "recent", news_title: fresh[0].title ?? null, news_url: fresh[0].url ?? null }
      : { news: "none", news_title: null, news_url: null };
  } catch {
    return { news: "unknown", news_title: null, news_url: null };
  }
}
