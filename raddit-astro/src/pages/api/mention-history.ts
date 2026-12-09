import type { APIRoute } from "astro";
import { getMentionHistory } from "@/lib/mentionHistory";
import { historyDb } from "@/lib/signals";
import { errMsg, jsonCached, jsonError } from "@/lib/respond";

// 언급 지도용 최근 72시간 시간별 언급·평소·순위·등급 (#174). 이력은 정시에 한 번 쌓인다.
// 읽기만 한다 — 운영은 dev 이력 DB 를 읽기 전용으로 연다(RADDIT_HISTORY_DB_PATH).
export const GET: APIRoute = async () => {
  try {
    return jsonCached(getMentionHistory(historyDb()), 300, 600);
  } catch (exc) {
    return jsonError(`이력 조회 실패: ${errMsg(exc)}`, 502);
  }
};
