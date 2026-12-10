import type { APIRoute } from "astro";
import { getMentionSeries } from "@/lib/mentionSeries";
import { historyDb } from "@/lib/signals";
import { TICKER_RE, errMsg, jsonCached, jsonError } from "@/lib/respond";

// 한 종목의 시간별 레딧 언급·평소 (#187) — 상세 가격 차트 겹침용. 이력은 정시에 한 번 쌓인다.
// 읽기만 한다 — 운영은 dev 이력 DB 를 읽기 전용으로 연다(RADDIT_HISTORY_DB_PATH).
export const GET: APIRoute = async ({ url }) => {
  const ticker = (url.searchParams.get("ticker") ?? "").toUpperCase();
  if (!TICKER_RE.test(ticker)) return jsonError("잘못된 티커입니다.", 400);
  try {
    return jsonCached(getMentionSeries(historyDb(), ticker), 300, 600);
  } catch (exc) {
    return jsonError(`언급 이력 조회 실패: ${errMsg(exc)}`, 502);
  }
};
