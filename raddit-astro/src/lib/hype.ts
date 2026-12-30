/**
 * 디자인 B "Hype Meter" (#211) — 화면 계산만 모은 순수 함수.
 *
 * - 정렬: 표가 카드로 바뀌어 열 머리가 사라졌다. 예전 표의 모든 열을 정렬 컨트롤로 고른다.
 * - 게이지: 집계된 24시간 언급을 24시간 전 집계와 비교한다. 가운데 = 같음, 오른쪽 = 늘었음.
 *   언급량이 늘었다는 사실만 보이고 가격 방향을 말하지 않는다.
 * - 별 등급: 신호 등급(강·급증·관찰)을 ★ 개수로.
 */

/** 예전 순위 표의 열 순서 그대로 — 정렬 컨트롤이 모두 덮는다 */
export const SORT_KEYS = ["rank", "ticker", "price", "chg", "bidask", "mentions", "upvotes", "move", "vol"] as const;
export type SortKey = (typeof SORT_KEYS)[number];

type RowLike = Record<string, any>;

export function sortVal(r: RowLike, key: string): number | string {
  if (key === "move") return r.rank_24h_ago ? r.rank_24h_ago - r.rank : Infinity;
  if (key === "bidask") return r.bidAskPct == null ? -Infinity : r.bidAskPct;
  if (key === "ticker") return r.ticker;
  const v = r[key];
  return v == null ? -Infinity : v;
}

/** dir = -1 내림차순, 1 오름차순. 원본은 건드리지 않는다. */
export function sortRows<T extends RowLike>(rows: readonly T[], key: string, dir: number): T[] {
  return [...rows].sort((a, b) => {
    const va = sortVal(a, key), vb = sortVal(b, key);
    return ((va < vb ? -1 : va > vb ? 1 : 0) as number) * dir;
  });
}

export function rankMove(d: RowLike): { cls: "new" | "up" | "down" | "flat"; txt: string } {
  if (d.noPrev) return { cls: "flat", txt: "–" }; // 하루 전 값을 주지 않는 출처 — 새로 들어온 것이 아니다
  if (!d.rank_24h_ago) return { cls: "new", txt: "NEW" };
  const diff = d.rank_24h_ago - d.rank;
  if (diff > 0) return { cls: "up", txt: "▲" + diff };
  if (diff < 0) return { cls: "down", txt: "▼" + (-diff) };
  return { cls: "flat", txt: "—" };
}

/** 지금·24시간 전 언급 합계. 24시간 전 값이 없는 종목은 양쪽에서 뺀다(새로 잡힌 종목이 바늘을 밀지 않게). */
export function mentionTotals(rows: readonly RowLike[]): { now: number; prev: number; tracked: number } {
  let now = 0, prev = 0, tracked = 0;
  for (const r of rows) {
    const m = r.mentions ?? 0;
    tracked += m;
    if (r.mentions_24h_ago == null) continue;
    now += m; prev += r.mentions_24h_ago;
  }
  return { now, prev, tracked };
}

/**
 * 게이지 바늘 위치 0..1. 0.5 = 24시간 전과 같음. 두 배면 0.75, 네 배 이상이면 오른쪽 끝 가까이.
 * 비교할 값이 없으면 가운데.
 */
export function gaugeValue(now: number, prev: number): number {
  if (!(now > 0) || !(prev > 0)) return 0.5;
  const v = 0.5 + Math.log2(now / prev) / 4;
  return Math.max(0.04, Math.min(0.96, v));
}

/** 바늘 회전 각도(도). 0..1 → -90..90 */
export const gaugeDeg = (v: number) => (v - 0.5) * 180;

export function stars(level: string | null | undefined): string {
  return level === "strong" ? "★★★" : level === "surge" ? "★★☆" : level === "watch" ? "★☆☆" : "";
}
