/**
 * 화면에 보이는 시각의 시간대 — 한국어 화면은 KST, 영어 화면은 미 동부(ET).
 * 미국 시장을 보는 영어권 방문자가 한국 시간을 직접 환산하지 않게 한다.
 * 포맷터는 시간대마다 한 번만 만든다(tz.ts 와 같은 이유, #172).
 */
import { translate, type Lang } from "./i18n";

export const displayTz = (lang: Lang) => (lang === "ko" ? "Asia/Seoul" : "America/New_York");
export const tzLabel = (lang: Lang) => (lang === "ko" ? "KST" : "ET");

const fmts = new Map<Lang, Intl.DateTimeFormat>();
function parts(tsSec: number, lang: Lang): Record<string, string> {
  let f = fmts.get(lang);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: displayTz(lang), hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    fmts.set(lang, f);
  }
  return Object.fromEntries(f.formatToParts(new Date(tsSec * 1000)).map(p => [p.type, p.value]));
}

/** "HH:mm:ss" */
export function hmsLabel(tsSec: number, lang: Lang): string {
  const p = parts(tsSec, lang);
  return `${p.hour}:${p.minute}:${p.second}`;
}

/** "12월 18일" / "Dec 18" */
export function monthDay(tsSec: number, lang: Lang): string {
  const p = parts(tsSec, lang);
  const m = Number(p.month), d = Number(p.day);
  return lang === "ko" ? `${m}월 ${d}일` : `${"Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[m - 1]} ${d}`;
}

/** 지도·신호 기록의 날짜(요일)와 "HH:mm" */
export function timeLabel(tsSec: number, lang: Lang): { day: string; hm: string } {
  const p = parts(tsSec, lang);
  const wd = translate(lang, "map.weekdays");
  const days = wd.includes(",") ? wd.split(",") : [...wd];
  const dow = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day))).getUTCDay();
  return { day: `${Number(p.month)}/${Number(p.day)} (${days[dow]})`, hm: `${p.hour}:${p.minute}` };
}

/**
 * 서버가 준 한국 시각 문자열("YYYY-MM-DD HH:mm:ss" 또는 "HH:mm:ss")을 화면 시간대로.
 * 날짜가 없으면 now 의 한국 날짜로 본다. 못 읽으면 받은 그대로.
 */
export function fromKst(s: string, lang: Lang, nowMs = Date.now()): string {
  if (lang === "ko") return s;
  const m = /^(?:(\d{4}-\d{2}-\d{2}) )?(\d{2}:\d{2}:\d{2})$/.exec(s ?? "");
  if (!m) return s;
  const day = m[1] ?? new Date(nowMs + 9 * 3600_000).toISOString().slice(0, 10);
  const ts = Date.parse(`${day}T${m[2]}+09:00`) / 1000;
  if (!Number.isFinite(ts)) return s;
  const p = parts(ts, lang), hms = `${p.hour}:${p.minute}:${p.second}`;
  return m[1] ? `${p.year}-${p.month}-${p.day} ${hms}` : hms;
}

/**
 * 차트 축·툴팁 시간대. 일봉 이상은 날짜만 보이므로 영어 화면은 UTC 로 — 주식 봉(장중 UTC)은 같은 날짜이고,
 * 자정 UTC 에 찍히는 크립토 봉이 미 동부로 하루 밀리지 않는다.
 */
export const chartTz = (lang: Lang, range: string) => (lang === "en" && range !== "min" ? "UTC" : displayTz(lang));
