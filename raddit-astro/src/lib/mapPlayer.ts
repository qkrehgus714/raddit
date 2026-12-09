/**
 * 언급 지도 재생 상태 (#174) — DOM 없는 순수 함수.
 *
 * pos 는 실수 프레임 위치(0 … n−1). 재생은 프레임당 secPerFrame 초, 끝에서 멈춘다.
 * 이력은 정시에 한 번 쌓이므로 페이지가 열려 있으면 한 시간에 한 칸씩 새 프레임이 붙는다.
 */
import type { MentionHistory } from "./mentionHistory";

export type Speed = 0.5 | 1 | 2 | 4;
export interface PlayerState {
  pos: number;
  playing: boolean;
  speed: Speed;
  /** prefers-reduced-motion — 보간·자동 재생 없이 시각 단위로만 */
  reduced: boolean;
  /** 마지막 프레임을 보고 있음 — 새 프레임이 오면 따라간다 */
  follow: boolean;
}

export const SEC_PER_FRAME = 1.1;

export function advance(s: PlayerState, dtSec: number, n: number, secPerFrame = SEC_PER_FRAME): PlayerState {
  const last = Math.max(0, n - 1);
  if (s.reduced) {
    const pos = Math.min(last, Math.max(0, Math.round(s.pos)));
    return { ...s, pos, playing: false, follow: pos === last };
  }
  if (!s.playing) return s;
  if (last === 0) return { ...s, pos: 0, playing: false, follow: true };
  const pos = s.pos + dtSec * s.speed / secPerFrame;
  if (pos >= last) return { ...s, pos: last, playing: false, follow: true };
  return { ...s, pos, follow: false };
}

/** 두 프레임 사이 점 위치. 한쪽이 없으면(목록에 들고 남) 있는 쪽 자리에서 페이드. */
export function interp(
  a: [number, number] | null, b: [number, number] | null, f: number,
): { p: [number, number] | null; opacity: number } {
  if (a && b) return { p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], opacity: 1 };
  if (a) return { p: a, opacity: 1 - f };
  if (b) return { p: b, opacity: f };
  return { p: null, opacity: 0 };
}

const SIG = (c: string | undefined) => c === "s" || c === "u";

/** from → to 한 칸 전진에서 강·급증으로 새로 들어온 종목. 점프·역방향은 파동을 내지 않는다. */
export function crossings(lv: Record<string, string>, from: number, to: number): string[] {
  if (to !== from + 1 || from < 0) return [];
  return Object.keys(lv).filter(tk => SIG(lv[tk][to]) && !SIG(lv[tk][from]));
}

/**
 * 정시 재조회 결과 합치기.
 *  none — 새 프레임 없음(같은 마지막 ts, 빈 응답, 더 오래된 응답) → 기존 유지
 *  one  — 기존 마지막 프레임 바로 뒤에 한 칸 붙음 → 한 칸 이동 애니메이션
 *  jump — 처음이거나 두 칸 이상 건너뜀 → 애니메이션 없이 교체
 */
export function mergeUpdate(
  old: MentionHistory | null, next: MentionHistory,
): { data: MentionHistory; step: "none" | "one" | "jump" } {
  const nl = next.frames.length;
  if (!old || !old.frames.length) return nl ? { data: next, step: "jump" } : { data: old ?? next, step: "none" };
  const oldLast = old.frames[old.frames.length - 1];
  if (!nl || next.frames[nl - 1] <= oldLast) return { data: old, step: "none" };
  return { data: next, step: nl >= 2 && next.frames[nl - 2] === oldLast ? "one" : "jump" };
}

/** 다음 정시 + offsetMin 분까지 남은 ms. 수집기는 정시 30초 뒤에 돌고 몇 분 안에 끝난다. */
export function nextFetchDelay(nowMs: number, offsetMin = 5): number {
  const H = 3_600_000, off = offsetMin * 60_000;
  const into = nowMs % H;
  return into < off ? off - into : H - into + off;
}
