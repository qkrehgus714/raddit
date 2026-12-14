/**
 * 상세 '레딧 지금' 대체값 (B1). 상세를 검색·레딧 밖 급등 표에서 열면 맥락이 없고, 언급 순위 탭 목록은
 * 가격 필터($5 미만 등)를 거친 것이라 $5 이상 종목은 늘 "상위 목록에 없음"으로 보였다.
 * 상세가 이미 받는 /api/mention-series 의 마지막 정시 스냅샷으로 채운다.
 */
import { ratioOf } from "./mentionMap";
import type { MentionSeriesData } from "./mentionOverlay";

export interface RedditNow { ts: number; m: number; b: number; ratio: number; rank: number | null; }

type SeriesLike = Pick<MentionSeriesData, "t" | "m" | "b" | "K"> & { rank?: number | null };

/** 마지막 정시 스냅샷에 그 종목이 있으면 그 값, 없으면(목록에서 빠짐·이력 없음) null */
export function latestReddit(s: SeriesLike): RedditNow | null {
  const i = s.t.length - 1;
  if (i < 0) return null;
  const m = s.m[i], b = s.b[i];
  if (m == null || b == null) return null;
  return { ts: s.t[i], m, b, ratio: ratioOf(m, b, s.K), rank: s.rank ?? null };
}
