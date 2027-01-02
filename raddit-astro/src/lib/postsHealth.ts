/**
 * 레딧 글 수집이 멈췄는지 — 상세의 게시물 칸, /api/version, /owner 가 모두 이 판정을 쓴다.
 * 기준은 가장 최근 글의 "작성 시각"이다. 수집 성공 기록(last_success)은 빈 응답에도 남아 못 믿는다.
 */

/** 평소에도 아카이브 도착이 몇 시간씩 늦는다(2026-12 실측, 길게는 6~7시간). 하루가 비면 멈춘 것으로 본다. */
export const POSTS_STALE_SEC = 24 * 3600;

export interface PostsHealth {
  /** 가장 최근 글의 작성 시각 (ISO, UTC) */
  last_at: string | null;
  lag_min: number | null;
  stale: boolean;
}

export function postsHealth(latestSec: number | null | undefined, nowMs: number = Date.now()): PostsHealth {
  if (!latestSec) return { last_at: null, lag_min: null, stale: true };
  const lag = Math.floor(nowMs / 1000) - latestSec;
  return { last_at: new Date(latestSec * 1000).toISOString(), lag_min: Math.floor(lag / 60), stale: lag >= POSTS_STALE_SEC };
}
