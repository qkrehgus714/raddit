import type { APIRoute } from "astro";
import { getDb } from "@/lib/db";
import { saveFeedback } from "@/lib/feedback";
import { readJson, sameOrigin } from "@/lib/postJson";
import { errMsg, jsonError } from "@/lib/respond";

// 의견 받기 (#240). 쓰기만 있고 읽기는 없다 — 읽기는 서버에서 scripts/visit-stats.mjs 로.
export const POST: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx.request.headers)) return jsonError("forbidden", 403);
  const body = await readJson(ctx.request, 8192);
  if (!body) return jsonError("bad_request", 400);
  const db = getDb();
  if (!db) return jsonError("unavailable", 503);
  let clientAddress = "";
  try { clientAddress = ctx.clientAddress; } catch { /* 주소를 모르는 경우 */ }
  try {
    const r = saveFeedback(db, body, { headers: ctx.request.headers, clientAddress });
    if (r === "rate_limited") return jsonError(r, 429);
    if (r !== "ok") return jsonError(r, 400);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.warn("[feedback] 의견을 저장하지 못했습니다:", errMsg(e));
    return jsonError("unavailable", 503);
  }
};
