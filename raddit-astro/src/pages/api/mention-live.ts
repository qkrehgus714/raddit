import type { APIRoute } from "astro";
import { getMentionHistory } from "@/lib/mentionHistory";
import { getMentionLive, historyDb, SIGNAL } from "@/lib/signals";
import { isMarketWindow } from "@/lib/spike";
import { errMsg, jsonCached, jsonError } from "@/lib/respond";

// 언급 지도 실시간 점 — 신호 폴러(장중 90초, 장외엔 언급만 2분)가 마지막으로 계산한 값만 돌려준다.
// 요청이 외부(ApeWisdom)를 부르지 않는다. 지도 종목(이력 캐시) + 지금 신호·관찰 종목, 약 3~5KB.
export const GET: APIRoute = async () => {
  try {
    const tickers = getMentionHistory(historyDb()).tickers;
    const pollS = (isMarketWindow() ? SIGNAL.POLL_MS : SIGNAL.LIVE_IDLE_MS) / 1000;
    return jsonCached({ ...getMentionLive(tickers), poll_s: pollS }, 30, 60);
  } catch (exc) {
    return jsonError(`실시간 언급 조회 실패: ${errMsg(exc)}`, 502);
  }
};
