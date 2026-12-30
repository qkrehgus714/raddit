import type { APIRoute } from "astro";
import { getDb } from "@/lib/db";
import { readJson, sameOrigin } from "@/lib/postJson";
import { jsonError } from "@/lib/respond";
import { trackEvent } from "@/lib/visits";

// 주요 동작 집계 (#240). 세지 않은 경우(봇·모르는 이름·속도 제한)도 204 — 보낸 쪽이 할 일이 없다.
export const POST: APIRoute = async (ctx) => {
  if (!sameOrigin(ctx.request.headers)) return jsonError("forbidden", 403);
  const body = await readJson(ctx.request, 512);
  if (!body) return jsonError("bad request", 400);
  let clientAddress = "";
  try { clientAddress = ctx.clientAddress; } catch { /* 주소를 모르는 경우 */ }
  trackEvent(getDb(), { name: body.name, value: body.value, headers: ctx.request.headers, clientAddress });
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
};
