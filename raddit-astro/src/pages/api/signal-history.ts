import type { APIRoute } from "astro";
import { getDb } from "@/lib/db";
import { signalHistory } from "@/lib/signalHistory";
import { historyDb } from "@/lib/signals";
import { errMsg, jsonCached, jsonError } from "@/lib/respond";

// 최근 7일 신호 기록 (F2) — 이벤트 표와 저장된 시세만 읽는다(외부 호출 없음).
export const GET: APIRoute = async () => {
  try {
    return jsonCached(signalHistory(getDb(), Math.floor(Date.now() / 1000), { priceDb: historyDb() }), 300, 600);
  } catch (exc) {
    return jsonError(`신호 기록 조회 실패: ${errMsg(exc)}`, 502);
  }
};
