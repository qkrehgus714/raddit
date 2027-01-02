import type { APIRoute } from "astro";
import { getDb } from "@/lib/db";
import { denyJson, endSession, ownerHash, ownerJson, sessionCookie } from "@/lib/owner";
import { sameOrigin } from "@/lib/postJson";

export const POST: APIRoute = async ({ request }) => {
  if (!ownerHash()) return denyJson(404);
  if (!sameOrigin(request.headers)) return ownerJson({ error: "forbidden" }, 403);
  const db = getDb();
  if (!db) return denyJson(503);
  endSession(db, request.headers);
  return ownerJson({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
};
