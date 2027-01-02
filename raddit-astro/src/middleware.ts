/**
 * Astro node standalone에는 서버 부팅 훅이 없어, 첫 요청에서 백그라운드
 * 작업들을 기동한다. 재시작 뒤 방문이 없어도 켜지도록 빌드된 서버가 자기 요청을 한 번
 * 보낸다 (integrations/wake.mjs, #246). 둘 다 멱등 — 요청마다 불러도 각각 1개만 돈다.
 * (급등 감시 폴러 #74 는 신호 탭으로 통합된 뒤 제거했다 — S6)
 *
 * - ensureHistoryCollect 언급·시세 이력 수집 (#112, 1시간)
 * - ensureAltCollect     다음 언급 출처 수집 (1시간, MENTION_FALLBACK 을 켰을 때만)
 * - ensureBskyCollect    Bluesky 종목 언급 (실시간, BSKY_COLLECT=1 일 때만)
 * - ensureSignalWatch    언급 급증 신호 (#128, 장중 90초)
 *
 * 응답이 정해진 뒤 페이지 조회를 센다 (visits.ts — 쿠키·IP 저장 없음). 실패해도 던지지 않는다.
 */
import { defineMiddleware } from "astro:middleware";
import { ensureBskyCollect } from "@/lib/bskyCollect";
import { ensureHistoryCollect } from "@/lib/history";
import { ensureAltCollect } from "@/lib/mentionSource";
import { ensureSignalWatch } from "@/lib/signals";
import { getDb } from "@/lib/db";
import { trackVisit } from "@/lib/visits";

export const onRequest = defineMiddleware(async (ctx, next) => {
  ensureHistoryCollect();
  ensureAltCollect();
  ensureBskyCollect();
  ensureSignalWatch();
  const res = await next();
  let clientAddress = "";
  try { clientAddress = ctx.clientAddress; } catch { /* 프리렌더 등 주소가 없는 경우 */ }
  trackVisit(getDb(), {
    method: ctx.request.method,
    url: ctx.url,
    headers: ctx.request.headers,
    status: res.status,
    contentType: res.headers.get("content-type"),
    clientAddress,
    lang: res.headers.get("content-language"),
  });
  return res;
});
