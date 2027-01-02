import { describe, expect, it } from "vitest";
import { POSTS_STALE_SEC, postsHealth } from "./postsHealth";

const T = Date.UTC(2026, 11, 17, 18, 6, 45) / 1000; // 12-18 03:06:45 KST — 아카이브의 마지막 글

describe("postsHealth — 레딧 글이 멈췄는지는 마지막 글의 작성 시각으로만 본다", () => {
  it("마지막 글 시각과 지난 분을 준다", () => {
    expect(postsHealth(T, (T + 3900) * 1000)).toEqual({ last_at: "2026-12-17T18:06:45.000Z", lag_min: 65, stale: false });
  });
  it("경계: 24시간", () => {
    expect(postsHealth(T, (T + POSTS_STALE_SEC - 1) * 1000).stale).toBe(false);
    expect(postsHealth(T, (T + POSTS_STALE_SEC) * 1000).stale).toBe(true);
    expect(POSTS_STALE_SEC).toBe(86_400);
  });
  it("모르면 정상으로 보이지 않는다", () => {
    expect(postsHealth(null, T * 1000)).toEqual({ last_at: null, lag_min: null, stale: true });
  });
});
