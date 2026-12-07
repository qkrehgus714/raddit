/**
 * Astro node standalone에는 서버 부팅 훅이 없어, 첫 요청에서 백그라운드
 * 작업들을 기동한다. 둘 다 멱등 — 요청마다 불러도 각각 1개만 돈다.
 * (급등 감시 폴러 #74 는 신호 탭으로 통합된 뒤 제거했다 — S6)
 *
 * - ensureHistoryCollect 언급·시세 이력 수집 (#112, 1시간)
 * - ensureSignalWatch    언급 급증 신호 (#128, 장중 90초)
 */
import { defineMiddleware } from "astro:middleware";
import { ensureHistoryCollect } from "@/lib/history";
import { ensureSignalWatch } from "@/lib/signals";

export const onRequest = defineMiddleware((_ctx, next) => {
  ensureHistoryCollect();
  ensureSignalWatch();
  return next();
});
