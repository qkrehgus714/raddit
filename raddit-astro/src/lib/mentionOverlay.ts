/**
 * 상세 가격 차트에 겹치는 레딧 언급 선 (#187, #189).
 *
 * lightweight-charts 시간축은 연속 시간이 아니라 "봉 칸"이다. 봉 시각이 아닌 점(정시 스냅샷)을
 * 그대로 넣으면 그 시각이 칸으로 끼어 일봉 사이에 시간 칸 24개가 생기고 캔들 간격이 무너진다.
 * 그래서 언급 값을 봉 시각에 맞춰 내린다.
 *
 * 5분봉 (#215): 정시 스냅샷은 그 시각을 담은 봉에 붙고, 다음 정시 전까지 계단으로 이어진다.
 * 선은 첫 스냅샷이 든 봉에서 시작한다. 마지막 스냅샷 값은 굴러가는 24시간 값이라 다음 정시 전까지 현재값이므로
 * 최신 봉까지 평평하게 이어진다(19:00 값이 19:37 봉까지). 다음 정시 스냅샷은 수집·캐시로 몇 분 늦게 보이므로
 * 끝에서만 정시 뒤 20분까지 더 잇는다. 그보다 늦거나 가운데 빠진 정시는 빈 칸이다. 예전엔 직전 값을 3시간까지
 * 이어 받아 빠진 정시를 덮었다.
 *
 * 일·주·월·년봉: 그 봉 마지막 거래일 장 마감(16:00 ET) 시각의 24시간 언급 하나를 쓴다 (#189).
 * 봉 구간은 달력으로 정한다(일·주 = 24시간·7일, 월·년 = 다음 달·해 첫날 0시 ET) — 다음 봉 시각으로
 * 자르면 야후가 끝에 붙이는 실시간 봉(예: 수 21:00:01) 때문에 진행 중인 주·월 봉이 끝난 봉처럼 값을 받았다.
 * 예전엔 "봉 구간 안 마지막 스냅샷"이었는데, 일봉 시각이 개장(09:30 ET)이라 구간이 다음 날
 * 개장 전까지 이어져 다음 날 아침 값·주말 값이 평일 봉에 들어갔다(NET 일봉의 V 자). 마감이
 * 아직 안 온 봉(오늘 진행 중)과 마감 시각 스냅샷이 없는 봉은 그리지 않는다 — 불완전한 값을
 * 완성된 값처럼 보이지 않게. 24시간 언급은 레딧 집계 자체가 굴러가는 창이라 수집을 시작한
 * 첫날도 마감 시각 값은 온전한 하루치다.
 */

/** 서버 /api/mention-series 응답 중 정렬에 쓰는 부분. t 는 오름차순 epoch 초. */
export interface MentionSeriesData {
  t: number[];
  /** 그 시각 24시간 언급 — 목록 밖이면 null */
  m: Array<number | null>;
  /** 평소(기준선) */
  b: Array<number | null>;
  K: number;
}

export interface OverlayPoint { time: number; m: number; b: number | null; k: number | null }
/** 값 없는 칸 — 선을 끊는다 */
export interface OverlayGap { time: number }

export const OVERLAY_BAR_SEC: Record<string, number> = {
  min: 300,
  day: 86_400,
  week: 7 * 86_400,
  month: 31 * 86_400,
  year: 366 * 86_400,
};
/** 언급 스냅샷 간격 — 정시마다 하나. 한 스냅샷 값은 다음 정시 전까지만 유효하다 */
export const OVERLAY_SAMPLE_SEC = 3600;
/** 마지막 스냅샷 뒤 다음 정시 스냅샷이 보이기까지 기다려 주는 시간 — 수집 지연 + 서버·화면 캐시(5분씩) */
export const OVERLAY_TAIL_GRACE_SEC = 20 * 60;

/** ×3 기준선 — 판정과 같은 평활: (M+K) ≥ 3(B+K) ⇔ M ≥ 3(B+K) − K. 지도 스파크와 같은 식. */
export const k3Of = (b: number, K: number) => 3 * (b + K) - K;

/** 장 마감 정시 스냅샷이 빠졌을 때 받아 주는 직전 스냅샷의 최대 거리 */
export const OVERLAY_CLOSE_SLACK_SEC = 2 * 3600;

const ET_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric", weekday: "short", hour: "numeric", hour12: false,
});
function etParts(sec: number) {
  const p: Record<string, string> = {};
  for (const x of ET_PARTS.formatToParts(new Date(sec * 1000))) p[x.type] = x.value;
  return { y: +p.year, mo: +p.month, d: +p.day, wd: p.weekday, h: +p.hour % 24 };
}

/** ET 날짜의 16:00(장 마감) epoch 초 — EST 면 21:00 UTC, EDT 면 20:00 UTC */
export function etCloseUtc(y: number, mo: number, d: number): number {
  const est = Date.UTC(y, mo - 1, d, 21) / 1000;
  return etParts(est).h === 16 ? est : est - 3600;
}

/** ET 날짜의 0시 epoch 초 */
function etMidnightUtc(y: number, mo: number, d: number): number {
  const est = Date.UTC(y, mo - 1, d, 5) / 1000;
  return etParts(est).h === 0 ? est : est - 3600;
}

/** 일·주·월·년 봉 t 의 구간 끝(제외) — 달력 기준 */
export function coarseBarEnd(t: number, range: string): number {
  if (range === "day") return t + 86_400;
  if (range === "week") return t + 7 * 86_400;
  const p = etParts(t);
  if (range === "month") return p.mo === 12 ? etMidnightUtc(p.y + 1, 1, 1) : etMidnightUtc(p.y, p.mo + 1, 1);
  if (range === "year") return etMidnightUtc(p.y + 1, 1, 1);
  return t + (OVERLAY_BAR_SEC[range] ?? 86_400);
}

/**
 * [t, end) 안에서 마지막 평일 장 마감 시각. 공휴일은 따지지 않는다 — 그날도 마감 시각의
 * 24시간 언급은 그 기간 끝 값으로 쓸 만하다.
 */
export function lastCloseIn(t: number, end: number): number | null {
  for (let day = Math.min(end - 1, t + 400 * 86_400); day >= t - 86_400; day -= 86_400) {
    const p = etParts(day);
    if (p.wd === "Sat" || p.wd === "Sun") continue;
    const c = etCloseUtc(p.y, p.mo, p.d);
    if (c < end && c >= t) return c;
  }
  return null;
}

/** t(오름차순)에서 x 미만인 마지막 인덱스, 없으면 −1 */
function lastBefore(t: number[], x: number): number {
  let lo = 0, hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo - 1;
}

/**
 * 봉 시각에 언급 값을 맞춘다. 이력이 닿지 않는 앞뒤 봉은 내보내지 않고,
 * 사이에 빈 봉은 값 없는 칸으로 선을 끊는다. 출력 시각은 모두 봉 시각(오름차순).
 */
export function alignMentions(s: MentionSeriesData, barTimes: number[], range: string): Array<OverlayPoint | OverlayGap> {
  if (!s.t.length || !barTimes.length) return [];
  const bars = [...new Set(barTimes)].sort((a, b) => a - b);
  const intraday = range === "min";
  const lastSnap = s.t[s.t.length - 1];
  const out: Array<OverlayPoint | OverlayGap> = [];
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i];
    let j: number;
    if (intraday) {
      // 봉 [t, end) 에 든 스냅샷, 없으면 한 시간 안의 직전 정시 값(계단). 그보다 오래되면 빈 칸 —
      // 마지막 스냅샷만 다음 정시가 늦게 보이는 만큼 더 잇는다.
      const end = Math.min(i + 1 < bars.length ? bars[i + 1] : Infinity, t + OVERLAY_BAR_SEC.min);
      j = lastBefore(s.t, end);
      const grace = j === s.t.length - 1 ? OVERLAY_TAIL_GRACE_SEC : 0;
      if (j >= 0 && s.t[j] <= t - OVERLAY_SAMPLE_SEC - grace) j = -1;
    } else {
      const end = coarseBarEnd(t, range);
      const close = lastCloseIn(t, end);
      // 마감 전(진행 중)이거나 이력 시작 전에 마감한 봉 → 값 없음 (앞뒤 빈 칸은 아래에서 버린다)
      if (close == null || close > lastSnap) { out.push({ time: t }); continue; }
      j = lastBefore(s.t, close + 1);
      if (j >= 0 && s.t[j] < close - OVERLAY_CLOSE_SLACK_SEC) j = -1;
    }
    const m = j >= 0 ? s.m[j] : null;
    if (m == null) { out.push({ time: t }); continue; }
    const b = s.b[j] ?? null;
    out.push({ time: t, m, b, k: b == null ? null : k3Of(b, s.K) });
  }
  // 앞뒤 빈 칸은 버린다 — 이력이 있는 구간만 그린다
  let a = 0, z = out.length;
  while (a < z && !("m" in out[a])) a++;
  while (z > a && !("m" in out[z - 1])) z--;
  return out.slice(a, z);
}

/** 일·주·월·년에서 선을 그리는 최소 언급 봉 수 — 이보다 적으면 몇 점이 잡음처럼 읽힌다 (#189) */
export const OVERLAY_MIN_BARS = 10;
/**
 * 월봉은 5봉부터 (#199) — 보관소 추정이 6개월이라 월봉은 많아야 6~7봉이다. 한 봉 = 한 달이라
 * 다섯 달이면 흐름으로 읽힌다. 년봉은 1~2봉뿐이라 그대로 10봉 기준(사실상 그리지 않음).
 */
export const OVERLAY_MIN_BARS_MONTH = 5;

/**
 * 이 범위에서 언급 봉 n 개면 선을 그릴 만한가. 5분봉은 하루 안 시간 흐름이라 한 봉부터 그린다.
 * n 은 실측과 보관소 추정 봉을 합한 수다 — 백필된 종목은 이력이 짧아도 일봉에서 선이 보인다.
 */
export function overlayReadable(range: string, n: number): boolean {
  if (range === "min") return n > 0;
  return n >= (range === "month" ? OVERLAY_MIN_BARS_MONTH : OVERLAY_MIN_BARS);
}

/** /api/mention-series 의 est 중 정렬에 쓰는 부분 (#199) */
export interface MentionEstimateData { t: number[]; m: Array<number | null> }

/**
 * 보관소 추정을 봉 시각에 맞춘다 (#199). 추정 시각은 평일 장 마감이라 실측과 같은 규칙(alignMentions)을
 * 그대로 쓴다 — 봉 마지막 거래일 마감 값. 평소·×3 기준은 실측 이력에서만 나오므로 null.
 * 추정은 이력 시작 전까지라 실측 봉과 겹치지 않는다(경계 봉은 실측 쪽 마감이 더 늦어 추정이 비운다).
 */
export function alignEstimate(est: MentionEstimateData | null | undefined, barTimes: number[], range: string): Array<OverlayPoint | OverlayGap> {
  if (!est?.t.length || range === "min") return [];
  return alignMentions({ t: est.t, m: est.m, b: est.t.map(() => null), K: 0 }, barTimes, range);
}

/** 일봉에서도 언급 선이 읽힐 만큼 이력이 쌓였다고 보는 길이 */
export const OVERLAY_LONG_DAYS = 14;

/**
 * 신호 탭에서 연 상세의 기본 차트 범위. 언급 이력이 짧으면(2026-12 기준 수집 시작 며칠째)
 * 일봉 124개 중 오른쪽 몇 봉에만 언급이 있어 겹쳐도 안 보인다 — 그동안은 5분봉(하루)으로 연다.
 * since 는 서버 이력 첫 프레임(초), 모르면 null.
 */
export function signalDetailRange(since: number | null, nowSec: number): "min" | "day" {
  return since != null && nowSec - since >= OVERLAY_LONG_DAYS * 86_400 ? "day" : "min";
}

/**
 * 정렬 결과 → LineSeries 데이터. lightweight-charts(v5.3)는 값 없는 칸(whitespace)을 건너뛰고
 * 앞뒤 점을 그대로 잇는다. 선분 (i−1 → i) 은 점 i−1 의 색으로 그려지므로, 공백 바로 앞 점을
 * 투명하게 해 공백을 건너는 선분을 지운다. f 가 null 을 내는 점(평소 없음)도 공백으로 본다.
 *
 * steps(계단선, #215): 선분 (i−1 → i) 은 y(i−1) 가로선(점 i−1 색) + x(i) 세로선(점 i 색)이라, 투명 점만으론
 * 공백 끝에 세로선이 남는다. 투명 점 값을 다음 값에 맞춰 그 세로선을 길이 0 으로 만든다. 투명 점 자기 값은
 * 계단선에서 원래 공백을 건너는 가로선에만 쓰이므로(투명) 보이는 모양은 바뀌지 않는다 — 값은 툴팁이 보여 준다.
 */
export function toLineData(
  pts: Array<OverlayPoint | OverlayGap>, f: (p: OverlayPoint) => number | null, opts: { steps?: boolean } = {},
): Array<{ time: number; value: number; color?: string }> {
  const out: Array<{ time: number; value: number; color?: string }> = [];
  let gapAfterLast = false;
  for (const p of pts) {
    const v = "m" in p ? f(p) : null;
    if (v == null) { gapAfterLast = true; continue; }
    if (gapAfterLast && out.length) {
      const prev = out[out.length - 1];
      prev.color = "transparent";
      if (opts.steps) prev.value = v;
    }
    gapAfterLast = false;
    out.push({ time: p.time, value: v });
  }
  return out;
}
