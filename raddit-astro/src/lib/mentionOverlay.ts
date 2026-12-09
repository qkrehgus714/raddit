/**
 * 상세 가격 차트에 겹치는 레딧 언급 선 (#187).
 *
 * lightweight-charts 시간축은 연속 시간이 아니라 "봉 칸"이다. 봉 시각이 아닌 점(정시 스냅샷)을
 * 그대로 넣으면 그 시각이 칸으로 끼어 일봉 사이에 시간 칸 24개가 생기고 캔들 간격이 무너진다.
 * 그래서 언급 값을 봉 시각에 맞춰 내린다 — 봉마다 "그 봉 구간 안 마지막 스냅샷"을 쓴다.
 *
 * 봉 구간 끝 = min(다음 봉 시각, 봉 시각 + 명목 길이). 명목 길이로 자르는 이유: 금요일 일봉 다음
 * 봉은 월요일이라, 그대로 두면 금요일 봉에 일요일 밤 값이 들어간다.
 * 5분봉은 구간 안에 정시 스냅샷이 없는 봉이 대부분이라 직전 스냅샷을 최대 3시간 이어 받는다
 * (수집이 한 번 빠져도 선이 끊기지 않게, 오래 멈췄으면 끊기게).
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
/** 봉 구간 안에 스냅샷이 없을 때 직전 스냅샷을 이어 받는 최대 시간 */
export const OVERLAY_HOLD_SEC = 3 * 3600;

/** ×3 기준선 — 판정과 같은 평활: (M+K) ≥ 3(B+K) ⇔ M ≥ 3(B+K) − K. 지도 스파크와 같은 식. */
export const k3Of = (b: number, K: number) => 3 * (b + K) - K;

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
  const nominal = OVERLAY_BAR_SEC[range] ?? OVERLAY_BAR_SEC.day;
  const out: Array<OverlayPoint | OverlayGap> = [];
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i];
    const end = Math.min(i + 1 < bars.length ? bars[i + 1] : Infinity, t + nominal);
    const from = Math.min(t, end - OVERLAY_HOLD_SEC);
    const j = lastBefore(s.t, end);
    const m = j >= 0 && s.t[j] >= from ? s.m[j] : null;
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
 */
export function toLineData(
  pts: Array<OverlayPoint | OverlayGap>, f: (p: OverlayPoint) => number | null,
): Array<{ time: number; value: number; color?: string }> {
  const out: Array<{ time: number; value: number; color?: string }> = [];
  let gapAfterLast = false;
  for (const p of pts) {
    const v = "m" in p ? f(p) : null;
    if (v == null) { gapAfterLast = true; continue; }
    if (gapAfterLast && out.length) out[out.length - 1].color = "transparent";
    gapAfterLast = false;
    out.push({ time: p.time, value: v });
  }
  return out;
}
