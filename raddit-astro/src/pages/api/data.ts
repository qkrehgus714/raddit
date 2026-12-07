import type { APIRoute } from "astro";
import { getData } from "@/lib/services";
import { parseDataParams } from "@/lib/dataParams";
import { errMsg, jsonCached, jsonError } from "@/lib/respond";

export const GET: APIRoute = async ({ url }) => {
  // 허용 목록 밖 값은 거절 — 값마다 캐시 키가 생겨 업스트림 호출이 늘어나지 않게 (B-1)
  const p = parseDataParams(url.searchParams);
  if (!p.ok) return jsonError(p.error, 400);
  try {
    return jsonCached(await getData(p.filter, p.maxPrice, p.minMentions, p.market), 120, 240);
  } catch (exc) {
    return jsonError(`데이터 수집 실패: ${errMsg(exc)}`, 502);
  }
};
