/**
 * 언급 지도 좌표·곡선·라벨 배치 (#174) — DOM 없는 순수 함수.
 *
 * 가로 = 평소 언급, 세로 = 지금 언급, 둘 다 로그. 배수 곡선은 서버 판정식 (M+K)/(B+K)=k 를
 * 그대로 그린다 — 점이 ×3 곡선 위에 있으면 서버 신호의 배수 조건을 넘은 것이다
 * (최소 언급·증가폭 조건이 따로 있어 곡선 위라도 신호가 아닐 수 있다).
 */
import type { MentionHistory } from "./mentionHistory";

export interface Box { W: number; H: number; pad: { l: number; r: number; t: number; b: number } }
export interface Scale {
  x(b: number): number; y(m: number): number;
  /** 화면 좌표 → 값 (곡선 검증·툴팁용) */
  bAt(px: number): number; mAt(py: number): number;
  /** 그림 영역 경계(화면 좌표): X0 왼쪽, X1 오른쪽, Y0 아래, Y1 위 */
  X0: number; X1: number; Y0: number; Y1: number;
  /** 값 범위(로그10) */
  lb0: number; lb1: number; lm0: number; lm1: number;
}

/** 로그 축 하한. 평소 0 은 0.2 에 붙인다(로그 0 방지). */
export const B_FLOOR = 0.2;
const M_FLOOR = 1;

export const ratioOf = (m: number, b: number, K: number) => (m + K) / (b + K);

export function makeScale(dom: { bMax: number; mMax: number }, box: Box): Scale {
  const lb0 = Math.log10(B_FLOOR), lb1 = Math.log10(Math.max(dom.bMax, 1) * 1.6);
  const lm0 = Math.log10(M_FLOOR), lm1 = Math.log10(Math.max(dom.mMax, 10) * 1.4);
  const X0 = box.pad.l, X1 = box.W - box.pad.r, Y0 = box.H - box.pad.b, Y1 = box.pad.t;
  return {
    x: (b) => X0 + (Math.log10(Math.max(b, B_FLOOR)) - lb0) / (lb1 - lb0) * (X1 - X0),
    y: (m) => Y0 - (Math.log10(Math.max(m, M_FLOOR)) - lm0) / (lm1 - lm0) * (Y0 - Y1),
    bAt: (px) => Math.pow(10, lb0 + (px - X0) / (X1 - X0) * (lb1 - lb0)),
    mAt: (py) => Math.pow(10, lm0 + (Y0 - py) / (Y0 - Y1) * (lm1 - lm0)),
    X0, X1, Y0, Y1, lb0, lb1, lm0, lm1,
  };
}

/** (M+K)/(B+K)=k 곡선을 그림 영역 안 점들로. */
export function ratioCurve(k: number, K: number, s: Scale, steps = 80): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const b = Math.pow(10, s.lb0 + (s.lb1 - s.lb0) * i / steps);
    const m = k * (b + K) - K;
    if (m >= M_FLOOR && Math.log10(m) <= s.lm1) pts.push([s.x(b), s.y(m)]);
  }
  return pts;
}

/** 축 범위 — 72시간 전체 최대값(재생 중 축이 흔들리지 않게). */
export function domainOf(h: MentionHistory): { bMax: number; mMax: number } {
  let bMax = 1, mMax = 10;
  for (const tk of h.tickers) {
    for (const v of h.b[tk] ?? []) if (v != null && v > bMax) bMax = v;
    for (const v of h.m[tk] ?? []) if (v != null && v > mMax) mMax = v;
  }
  return { bMax, mMax };
}

export type MapLevel = "strong" | "surge" | "watch";
const LV: Record<string, MapLevel | null> = { s: "strong", u: "surge", w: "watch", "-": null };
export const levelAt = (h: MentionHistory, tk: string, i: number): MapLevel | null => LV[h.lv[tk]?.[i] ?? "-"] ?? null;

export interface ListItem { ticker: string; m: number; b: number; rank: number | null; ratio: number; level: "strong" | "surge" }

/** 그 시각 신호(강·급증) 종목 — 배수 큰 순. 관찰은 목록에 넣지 않는다(서버 신호 탭과 같다). */
export function listAt(h: MentionHistory, i: number): ListItem[] {
  const out: ListItem[] = [];
  for (const tk of h.tickers) {
    const lv = levelAt(h, tk, i), m = h.m[tk]?.[i], b = h.b[tk]?.[i];
    if ((lv !== "strong" && lv !== "surge") || m == null || b == null) continue;
    out.push({ ticker: tk, m, b, rank: h.r[tk]?.[i] ?? null, ratio: ratioOf(m, b, h.K), level: lv });
  }
  return out.sort((a, b) => b.ratio - a.ratio || b.m - a.m);
}

export interface LabelPt { id: string; x: number; y: number; r: number; prio: number }
export interface LabelPos { x: number; y: number; w: number }

/**
 * 이름 후보 (점검 D4). 신호·선택(넓은 화면은 관찰까지)에 이름을 달고, 그게 3개 미만이면 나머지 중
 * 언급 상위 몇 개(넓은 화면 5, 좁은 화면 3)에 흐린 이름을 더한다 — 신호가 없을 때 회색 점만 남지 않게.
 * 흐린 이름은 우선순위가 가장 낮아 자리가 없으면 먼저 빠진다.
 */
export function labelCands<P extends { tk: string; m: number; lv: string | null; sig: boolean; ratio: number }>(
  pts: P[], sel: string | null, narrow: boolean,
): Array<P & { prio: number; faint: boolean }> {
  const main = pts.filter(p => p.sig || p.tk === sel || (!narrow && p.lv === "watch"));
  const out = main.map(p => ({ ...p, faint: false, prio: (p.tk === sel ? 1e6 : 0) + (p.sig ? 1e4 : 0) + p.ratio }));
  if (main.length >= 3) return out;
  const rest = pts.filter(p => !main.includes(p)).sort((a, b) => b.m - a.m).slice(0, narrow ? 3 : 5);
  return [...out, ...rest.map(p => ({ ...p, faint: true, prio: -1e4 + p.m / 1e6 }))];
}

/** 화면 폭별 라벨 상한 — 좁은 화면에서 이름이 점을 덮지 않게. */
export const labelCap = (W: number) => (W < 500 ? 10 : 24);
const ASC = 13, DESC = 4; // 12px 글꼴 실제 박스 높이(≈16px)보다 조금 크게
/** 대략 글자 폭(12px 굵은 글꼴 기준): 영문 대문자·숫자 7.8, 한글 11.5, 그 밖 6.5 */
export const labelWidth = (text: string) =>
  [...text].reduce((w, c) => w + (/[가-힣]/.test(c) ? 11.5 : /[A-Z0-9]/.test(c) ? 7.8 : 6.5), 2);
/** text-anchor=end 로 그린 글자의 박스(곡선 이름 같은 고정 라벨을 장애물로 넘길 때) */
export const endAnchored = (text: string, x: number, y: number): LabelPos => {
  const w = labelWidth(text); return { x: x - w, y, w };
};

/**
 * 우선순위 높은 것부터 오른쪽 → 왼쪽 → 위 → 아래 순으로 빈 자리를 찾는다.
 * 자리가 없거나 상한을 넘으면 null(라벨 숨김). blocked(곡선 이름 등)·다른 종목 점(dots)과도 겹치지 않는다.
 * 반환 x,y 는 text 의 start·baseline.
 */
export function placeLabels(
  pts: LabelPt[], box: Box, opts?: { max?: number; blocked?: LabelPos[]; dots?: Array<{ id: string; x: number; y: number; r: number }> },
): Map<string, LabelPos | null> {
  const max = opts?.max ?? labelCap(box.W);
  const out = new Map<string, LabelPos | null>();
  const taken: LabelPos[] = [...(opts?.blocked ?? [])];
  let placed = 0;
  const hit = (a: LabelPos) => taken.some(b => a.x < b.x + b.w && b.x < a.x + a.w && a.y - ASC < b.y + DESC && b.y - ASC < a.y + DESC);
  // 라벨이 다른 종목의 점을 덮지 않게(자기 점은 제외). 기본은 라벨 후보 점들.
  const dots = opts?.dots ?? pts;
  const onDot = (a: LabelPos, self: string) => dots.some(d => d.id !== self
    && a.x < d.x + d.r && d.x - d.r < a.x + a.w && a.y - ASC < d.y + d.r && d.y - d.r < a.y + DESC);
  const inside = (a: LabelPos) => a.x >= 0 && a.x + a.w <= box.W && a.y - ASC >= 0 && a.y + DESC <= box.H;
  for (const p of [...pts].sort((a, b) => b.prio - a.prio)) {
    if (placed >= max) { out.set(p.id, null); continue; }
    const w = labelWidth(p.id);
    const cands: LabelPos[] = [
      { x: p.x + p.r + 3, y: p.y + 4, w },
      { x: p.x - p.r - 3 - w, y: p.y + 4, w },
      { x: p.x - w / 2, y: p.y - p.r - 3, w },
      { x: p.x - w / 2, y: p.y + p.r + ASC + 1, w },
    ];
    const pos = cands.find(c => inside(c) && !hit(c) && !onDot(c, p.id)) ?? null;
    if (pos) { taken.push(pos); placed++; }
    out.set(p.id, pos);
  }
  return out;
}

/** 상세 72시간 그래프 경로 — 지금 언급(m)·평소(b)·×3 기준(k). null 에서 선을 끊는다. */
export function sparkPaths(m: Array<number | null>, b: Array<number | null>, K: number, w: number, h: number, pad = 4) {
  const n = m.length;
  const k3 = (v: number) => 3 * (v + K) - K;
  let vmax = 4;
  for (let j = 0; j < n; j++) {
    if (m[j] != null) vmax = Math.max(vmax, m[j]!);
    if (b[j] != null) vmax = Math.max(vmax, k3(b[j]!));
  }
  const sx = (j: number) => pad + (n > 1 ? j / (n - 1) : 0) * (w - 2 * pad);
  const sy = (v: number) => h - pad - v / vmax * (h - 2 * pad);
  const path = (arr: Array<number | null>, f: (v: number) => number) => {
    let d = "", pen = false;
    arr.forEach((v, j) => {
      if (v == null) { pen = false; return; }
      d += (pen ? "L" : "M") + sx(j).toFixed(1) + "," + sy(f(v)).toFixed(1);
      pen = true;
    });
    return d;
  };
  return { m: path(m, v => v), b: path(b, v => v), k: path(b, k3), vmax, sx };
}

/** 가격 참고선 — 값 범위를 위아래로 꽉 채운 꺾은선. 값이 2개 미만이면 빈 경로. */
export function linePath(vals: number[], w: number, h: number, pad = 3): string {
  if (vals.length < 2) return "";
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  return vals.map((v, j) => `${j ? "L" : "M"}${(pad + j / (vals.length - 1) * (w - 2 * pad)).toFixed(1)},${(h - pad - (v - lo) / span * (h - 2 * pad)).toFixed(1)}`).join("");
}
