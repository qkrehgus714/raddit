import type { APIRoute } from "astro";
import { getDb } from "@/lib/db";
import { createSession, denyJson, ownerHash, ownerJson, sessionCookie, tryLogin } from "@/lib/owner";
import { readJson, sameOrigin } from "@/lib/postJson";
import { errMsg } from "@/lib/respond";

// 오너 로그인 (#252). 비밀번호는 어디에도 기록하지 않는다.
export const POST: APIRoute = async (ctx) => {
  const hash = ownerHash();
  if (!hash) return denyJson(404);
  const { headers } = ctx.request;
  if (!sameOrigin(headers)) return ownerJson({ error: "forbidden" }, 403);
  const body = await readJson(ctx.request, 1024);
  if (typeof body?.password !== "string") return ownerJson({ error: "bad request" }, 400);
  const db = getDb();
  if (!db) return denyJson(503);
  let clientAddress = "";
  try { clientAddress = ctx.clientAddress; } catch { /* 주소를 모르는 경우 */ }
  try {
    const r = await tryLogin(body.password, hash, headers, clientAddress);
    if (r.ok) return ownerJson({ ok: true }, 200, { "Set-Cookie": sessionCookie(createSession(db, hash)) });
    if (r.retryAfter) return ownerJson({ error: "rate_limited" }, 429, { "Retry-After": String(r.retryAfter) });
    return denyJson(401);
  } catch (e) {
    console.warn("[owner] 로그인을 처리하지 못했습니다:", errMsg(e));
    return denyJson(503);
  }
};
