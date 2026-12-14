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

/** /api/mention-live 응답 — 신호 폴러가 마지막으로 계산한 [언급, 평소, 레딧 순위, 등급] */
export interface LiveSnap {
  ts: number;
  changed_at: number;
  m: Record<string, [number, number, number | null, string]>;
  poll_s?: number;
}

/**
 * 시간별 이력 뒤에 실시간 스냅샷을 프레임으로 붙인다(원본은 그대로).
 * 이력 마지막 시각보다 새 것만 붙이고, 이력에 없던 종목은 신호·관찰일 때만 새로 넣는다.
 * 두 개를 주면 둘 다 붙는다 — 직전 실시간 → 새 실시간 이동 애니메이션의 시작점.
 */
export function withLive(h: MentionHistory, lives: LiveSnap[]): MentionHistory {
  const lastTs = h.frames[h.frames.length - 1] ?? -Infinity;
  const add = lives.filter(l => l.ts > lastTs).sort((a, b) => a.ts - b.ts);
  if (!add.length) return h;
  const n = h.frames.length;
  const extra = new Set<string>();
  for (const l of add) for (const [tk, v] of Object.entries(l.m)) if (!h.m[tk] && v[3] !== "-") extra.add(tk);
  const tickers = [...h.tickers, ...extra];
  const out: MentionHistory = {
    ...h,
    frames: [...h.frames, ...add.map(l => l.ts)],
    baseline: [...h.baseline, ...add.map(() => h.baseline[n - 1] ?? (["24h", 0] as ["24h", number]))],
    tickers, m: {}, b: {}, r: {}, lv: {},
  };
  for (const tk of tickers) {
    const pad = <T,>(arr: T[] | undefined) => arr ?? Array<T | null>(n).fill(null) as T[];
    out.m[tk] = [...pad(h.m[tk]), ...add.map(l => l.m[tk]?.[0] ?? null)];
    out.b[tk] = [...pad(h.b[tk]), ...add.map(l => l.m[tk]?.[1] ?? null)];
    out.r[tk] = [...pad(h.r[tk]), ...add.map(l => l.m[tk]?.[2] ?? null)];
    out.lv[tk] = (h.lv[tk] ?? "-".repeat(n)) + add.map(l => l.m[tk]?.[3] ?? "-").join("");
  }
  return out;
}

/** 지도 '소형주만' 보기 (F1) — keep 에 든 종목만 남긴다. 프레임·기준선은 그대로(재생 위치가 안 바뀐다). */
export function onlyTickers(h: MentionHistory, keep: ReadonlySet<string>): MentionHistory {
  const tickers = h.tickers.filter(t => keep.has(t));
  const pick = <T,>(o: Record<string, T>) => Object.fromEntries(tickers.map(t => [t, o[t]])) as Record<string, T>;
  return { ...h, tickers, m: pick(h.m), b: pick(h.b), r: pick(h.r), lv: pick(h.lv) };
}

/**
 * 이력을 바꿔 넣을 때 보던 시각 유지 — 옛 배열의 pos 가 가리키던 ts 를 새 배열에서 찾는다.
 * 같은 ts 가 없으면(창 밖으로 밀림·수집 공백) 가장 가까운 시각.
 */
export function remapPos(oldFrames: number[], newFrames: number[], pos: number): number {
  if (!oldFrames.length || !newFrames.length) return 0;
  const i = Math.min(oldFrames.length - 1, Math.max(0, Math.round(pos))), t = oldFrames[i];
  const j = newFrames.indexOf(t);
  if (j >= 0) return Math.min(newFrames.length - 1, Math.max(0, j + (pos - i)));
  let best = 0;
  for (let k = 1; k < newFrames.length; k++) if (Math.abs(newFrames[k] - t) < Math.abs(newFrames[best] - t)) best = k;
  return best;
}

/** 실시간 스냅샷 두 개가 지도에 그릴 값(언급·기준선·순위·등급)이 모두 같은가 */
export function sameLive(a: LiveSnap, b: LiveSnap): boolean {
  const ka = Object.keys(a.m), kb = Object.keys(b.m);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    const x = a.m[k], y = b.m[k];
    if (!y || x.length !== y.length || x.some((v, i) => v !== y[i])) return false;
  }
  return true;
}
