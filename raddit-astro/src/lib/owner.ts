/**
 * 오너 전용 통계의 로그인 (#252). 운영에는 앞단 인증이 없으므로 여기가 유일한 문이다.
 *
 * - 비밀번호는 환경변수 OWNER_PASSWORD_HASH 에 해시로만. 없거나 깨졌으면 페이지·API 모두 404.
 * - 세션 토큰은 무작위 256비트이고 DB 에는 해시만 둔다. 만료·로그아웃·비밀번호 교체를 서버가 판정한다.
 * - 시도 제한은 해시 계산 **전에** 센다 — 동시에 보내도 넘지 못하고, 계산 부하로 서버를 멈추지도 못한다.
 */
import type { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { collectHealth } from "./collectHealth";
import { getDb } from "./db";
import { FEEDBACK_KINDS } from "./feedbackRules";
import { parseHash, verifyPassword } from "./ownerPassword.mjs";
import { jsonError } from "./respond";
import { breakdown, dailyVisits, feedbackCounts, recentFeedback, sinceDay, sumDays } from "./visitStats.mjs";
import { clientIp, ipBlock } from "./visits";

/** __Host- 접두어: 브라우저가 Secure·Path=/·Domain 없음을 강제한다. */
export const OWNER_COOKIE = "__Host-raddit_owner";
export const SESSION_SEC = 7 * 86_400;

/** 검색 제외·캐시 금지. 오너 페이지와 API 의 모든 응답에 붙인다. */
export const OWNER_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
} as const;

export function ownerJson(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...OWNER_HEADERS, ...extra } });
}

/** 쓸 수 있는 해시 문자열. 없거나 모양이 틀리면 null (= 기능 꺼짐). */
export function ownerHash(): string | null {
  const h = process.env.OWNER_PASSWORD_HASH?.trim();
  return h && parseHash(h) ? h : null;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** 세션을 열고 토큰 원문을 돌려준다. */
export function createSession(db: DatabaseSync, hash: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const token = randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM owner_session WHERE expires_at <= ? OR password_id <> ?").run(nowSec, sha(hash));
  db.prepare("INSERT INTO owner_session (token_hash, password_id, expires_at) VALUES (?, ?, ?)").run(sha(token), sha(hash), nowSec + SESSION_SEC);
  return token;
}

function tokenOf(headers: Headers): string | null {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const [k, v] = part.trim().split("=");
    if (k === OWNER_COOKIE && v && /^[\w-]{43}$/.test(v)) return v;
  }
  return null;
}

export function checkSession(db: DatabaseSync, hash: string, headers: Headers, nowSec = Math.floor(Date.now() / 1000)): boolean {
  const token = tokenOf(headers);
  // 토큰을 해시해서 찾으므로 비교 시간으로 토큰을 알아낼 수 없다
  return !!token && !!db.prepare("SELECT 1 FROM owner_session WHERE token_hash = ? AND password_id = ? AND expires_at > ?")
    .get(sha(token), sha(hash), nowSec);
}

export function endSession(db: DatabaseSync, headers: Headers): void {
  const token = tokenOf(headers);
  if (token) db.prepare("DELETE FROM owner_session WHERE token_hash = ?").run(sha(token));
}

export const sessionCookie = (token: string, maxAge = SESSION_SEC) =>
  `${OWNER_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

/** 15분에 한 주소(IPv6 는 /64) 5번, 전체 60번. 주소는 메모리에만 둔다. */
const WINDOW_SEC = 900, PER_IP = 5, TOTAL = 60;
let win = { start: 0, total: 0, byIp: new Map<string, number>() };
let queue: Promise<unknown> = Promise.resolve();
export function resetLoginLimit(): void { win = { start: 0, total: 0, byIp: new Map() }; }

/** 시도 한 번을 먼저 센다. 상한이면 풀릴 때까지 남은 초, 아니면 성공했을 때 부를 취소 함수. */
export function takeAttempt(ip: string, nowSec: number): { retryAfter: number } | { refund: () => void } {
  if (nowSec - win.start >= WINDOW_SEC) win = { start: nowSec, total: 0, byIp: new Map() };
  const w = win, n = w.byIp.get(ip) ?? 0;
  if (n >= PER_IP || w.total >= TOTAL) return { retryAfter: w.start + WINDOW_SEC - nowSec };
  w.byIp.set(ip, n + 1);
  w.total++;
  return { refund: () => { w.byIp.delete(ip); w.total--; } };
}

export type LoginResult = { ok: true } | { ok: false; retryAfter?: number };

export async function tryLogin(password: string, hash: string, headers: Headers, clientAddress: string): Promise<LoginResult> {
  const slot = takeAttempt(ipBlock(clientIp(headers, clientAddress)), Math.floor(Date.now() / 1000));
  if ("retryAfter" in slot) return { ok: false, retryAfter: slot.retryAfter };
  // scrypt 는 한 번에 32MB 를 쓴다 — 줄을 세워 하나씩만 계산한다
  const check = queue.then(() => verifyPassword(password, parseHash(hash)!));
  queue = check.catch(() => {});
  if (!(await check)) return { ok: false };
  slot.refund();
  return { ok: true };
}

/** API 공용 문지기. 통과하면 DB, 아니면 그대로 돌려줄 응답. 설정 없음 404 → DB 없음 503 → 세션 없음 401. */
export function ownerGate(headers: Headers): { db: DatabaseSync } | { deny: 404 | 503 | 401 } {
  const hash = ownerHash();
  if (!hash) return { deny: 404 };
  const db = getDb();
  if (!db) return { deny: 503 };
  return checkSession(db, hash, headers) ? { db } : { deny: 401 };
}

export const denyJson = (status: number) => {
  const r = jsonError(status === 404 ? "not found" : status === 401 ? "unauthorized" : "unavailable", status);
  for (const [k, v] of Object.entries(OWNER_HEADERS)) r.headers.set(k, v);
  return r;
};

export const PERIODS = [1, 7, 30] as const;
export const FEEDBACK_FILTERS = ["real", ...FEEDBACK_KINDS, "test"] as const;
export const FEEDBACK_LIMIT = 50;

/** 페이지와 API 가 같이 쓰는 자료. 모르는 days·kind 는 기본값(7일·시험 제외)으로 본다. */
export function ownerReport(db: DatabaseSync, q: URLSearchParams, now = Date.now()) {
  const days = PERIODS.find(d => String(d) === q.get("days")) ?? 7;
  const kind = FEEDBACK_FILTERS.find(k => k === q.get("kind")) ?? "real";
  const rows = dailyVisits(db, 30, now);
  const byDay = new Map(rows.map(r => [r.day, r]));
  return {
    days, kind,
    collection: collectHealth(now),
    totals: PERIODS.map(d => sumDays(rows, d, now)),
    /** 오래된 날부터 30칸 — 조회가 없는 날은 0 */
    daily: Array.from({ length: 30 }, (_, i) => {
      const day = sinceDay(30 - i, now), r = byDay.get(day);
      return { day, views: r?.views ?? 0, visitors: r?.visitors ?? 0 };
    }),
    ...breakdown(db, { days, now }),
    feedbackCounts: feedbackCounts(db),
    feedback: recentFeedback(db, { limit: FEEDBACK_LIMIT, kind }),
  };
}
