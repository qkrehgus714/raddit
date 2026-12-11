/**
 * 언급 지도 상시 움직임 — DOM 없는 순수 계산.
 *
 * ③ 미끄러짐: 새 값이 오면 지금 그려진 자리에서 새 자리까지 다음 갱신 예정 시각까지 등속(선형)으로 간다.
 *    이동 중에 또 새 값이 오면 그 순간 위치에서 새 목표로 다시 등속 출발한다(멈춤·튐 없음).
 *    숫자·목록·판정은 새 값을 바로 쓰고, 점의 위치만 늦게 따라간다.
 * ① 맥박: 최근 약 3시간 언급 증가율(%/시)로 주기를 정한다. 늘지 않으면 맥박 없음.
 */

export type XY = [number, number];

/** 점 하나의 이동. from 은 화면 좌표, 목표는 그릴 때마다 지금 축으로 다시 계산한다 */
export interface Glide {
  from: XY;
  /** 시작 시각(performance.now ms) */
  t0: number;
  /** 길이(ms) */
  dur: number;
}

/** 시각 now 에 그릴 자리. 시간 비율 그대로(이징 없음) */
export function glideAt(g: Glide, to: XY, now: number): { p: XY; done: boolean } {
  if (!(g.dur > 0)) return { p: to, done: true };
  const k = Math.min(1, Math.max(0, (now - g.t0) / g.dur));
  if (k >= 1) return { p: to, done: true };
  return { p: [g.from[0] + (to[0] - g.from[0]) * k, g.from[1] + (to[1] - g.from[1]) * k], done: false };
}

/** 새 목표가 생겼을 때 출발점 — 움직이던 중이면 지금 그려진 자리, 아니면 직전 목표 */
export function glideFrom(cur: Glide | undefined, prevTo: XY, now: number): XY {
  return cur ? glideAt(cur, prevTo, now).p : prevTo;
}

const MAX_GLIDE_MS = 5 * 60_000;

/**
 * 다음 갱신 예정까지(ms). 서버 폴러가 값을 바꾸는 주기(poll_s)가 기준이고,
 * 클라이언트 조회 간격보다 빨리 새 값을 볼 수는 없으니 그보다 짧게 잡지 않는다.
 */
export function glideDuration(pollS: number | undefined, clientMs: number): number {
  const ms = Number.isFinite(pollS) && (pollS as number) > 0 ? (pollS as number) * 1000 : clientMs;
  return Math.min(MAX_GLIDE_MS, Math.max(clientMs, ms));
}

/** 미끄러짐만 있을 때 그리기 빈도 — 한 번에 0.5px 이하가 되는 만큼, 1~15fps */
export function glideFps(pxPerSec: number): number {
  return Math.max(1, Math.min(15, Math.ceil(Math.max(0, pxPerSec) * 2)));
}

export const PULSE_FPS = 20;

/** 맥박 주기(초). 증가 없음·줄어듦 → 0(맥박 없음). 거의 안 늚 6초 ~ 시간당 +16% 이상 1.2초 */
export function pulsePeriod(pctPerHour: number): number {
  if (!(pctPerHour > 0)) return 0;
  return Math.max(1.2, Math.min(6, 6 / (1 + pctPerHour / 4)));
}

/** 맥박 세기 0~1 — 주기 T(초), 종목별 위상 phase(0~1) */
export function pulseWave(tSec: number, T: number, phase: number): number {
  if (!(T > 0)) return 0;
  return 0.5 - 0.5 * Math.cos(2 * Math.PI * (tSec / T + phase));
}

/** 종목별 고정 위상 — 모든 점이 한꺼번에 뛰지 않게 */
export function phaseOf(tk: string): number {
  let h = 0;
  for (const c of tk) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (h % 1000) / 1000;
}

/**
 * 프레임 i 의 언급과, 그보다 3시간 이상 전인 가장 늦은 프레임의 언급을 비교한 증가율.
 * per = 회/시, pct = 복리 %/시. 그 시각에 목록 밖(null)이거나 0 이면 계산하지 않는다.
 */
export function growthRate(
  frames: number[], m: Array<number | null>, i: number, windowSec = 3 * 3600,
): { per: number; pct: number; hrs: number } | null {
  const now = m[i], ts = frames[i];
  if (now == null || ts == null) return null;
  let j = -1;
  for (let k = i - 1; k >= 0; k--) if (frames[k] <= ts - windowSec) { j = k; break; }
  if (j < 0) return null;
  const m0 = m[j];
  if (m0 == null || m0 <= 0) return null;
  const hrs = (ts - frames[j]) / 3600;
  return { per: (now - m0) / hrs, pct: (Math.pow(now / m0, 1 / hrs) - 1) * 100, hrs };
}

const SIG = (c: string | undefined) => c === "s" || c === "u";

/** 이전 화면(prevLv 의 prevIdx)엔 강·급증이 아니었고 새 화면(nextLv 의 nextIdx)엔 강·급증인 종목 */
export function enteredSignal(
  prevLv: Record<string, string>, prevIdx: number, nextLv: Record<string, string>, nextIdx: number,
): string[] {
  return Object.keys(nextLv).filter(tk => SIG(nextLv[tk][nextIdx]) && !SIG(prevLv[tk]?.[prevIdx]));
}

/**
 * 미끄러지는 점 뒤의 짧은 꼬리(#221): 지금 자리 p 에서 출발점 쪽으로 최대 max px.
 * 아직 거의 안 움직였으면(0.5px 미만) null.
 */
export function glideTail(from: XY, p: XY, max = 28): [XY, XY] | null {
  const dx = p[0] - from[0], dy = p[1] - from[1], d = Math.hypot(dx, dy);
  if (!(d >= 0.5)) return null;
  const k = Math.min(d, max) / d;
  return [[p[0] - dx * k, p[1] - dy * k], p];
}

/**
 * 실시간 갱신 때 언급 배수가 바뀐 종목(#221) — 목록 행을 잠깐 물들인다.
 * prev 에 없던 종목(새로 들어옴)은 세지 않는다. eps 이하 변화도 무시.
 */
export function rateChanges(prev: ReadonlyMap<string, number>, next: ReadonlyMap<string, number>, eps = 0.05): { up: Set<string>; down: Set<string> } {
  const up = new Set<string>(), down = new Set<string>();
  for (const [tk, v] of next) {
    const o = prev.get(tk);
    if (o == null || Math.abs(v - o) <= eps) continue;
    (v > o ? up : down).add(tk);
  }
  return { up, down };
}
