import type { APIRoute } from "astro";
import { getSignals } from "@/lib/signals";
import { errMsg, jsonCached, jsonError } from "@/lib/respond";

// 언급 급증 신호 (#128). 계산은 서버 폴러가 하고 여기서는 최신 결과를 직렬화만 한다.
// 1차는 주식만 — 크립토는 설계 비목표.
export const GET: APIRoute = async ({ url }) => {
  const market = url.searchParams.get("market");
  if (market != null && market !== "stocks") {
    return jsonError("market 은 stocks 만 지원합니다.", 400);
  }
  try {
    return jsonCached(await getSignals(), 60, 120);
  } catch (exc) {
    return jsonError(`신호 계산 실패: ${errMsg(exc)}`, 502);
  }
};
