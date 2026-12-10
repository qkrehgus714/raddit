import type { APIRoute } from "astro";
import { getInsiderData } from "@/lib/services";
import { TICKER_RE, errMsg, jsonCached, jsonError } from "@/lib/respond";

export const GET: APIRoute = async ({ url }) => {
  const ticker = (url.searchParams.get("ticker") ?? "").toUpperCase();
  if (!TICKER_RE.test(ticker)) return jsonError("잘못된 티커입니다.", 400);
  // SEC Form 4 기반 — 미국 상장 주식만. 해외 접미사(.TO·.KS)·크립토(-USD)는 업스트림을 부르지 않는다
  if (ticker.includes(".") || ticker.endsWith("-USD")) return jsonError("미국 상장 주식만 지원합니다.", 400);
  try {
    const payload = await getInsiderData(ticker);
    const ttl = payload.error ? 60 : 600;
    return jsonCached(payload, ttl, ttl);
  } catch (exc) {
    return jsonError(`내부자 매매 데이터 수집 실패: ${errMsg(exc)}`, 502);
  }
};
