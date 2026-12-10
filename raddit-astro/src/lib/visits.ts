/**
 * 방문 집계 — 외부 분석 서비스·쿠키 없이 자체 이력 DB 에 페이지 조회를 남긴다.
 *
 * 남기는 것: 시각, 경로(쿼리 제외), 외부 리퍼러 호스트, utm_source, 방문자 해시.
 * 남기지 않는 것: IP, User-Agent, 쿼리 전체, 쿠키.
 *
 * 방문자 해시 = sha256(그날 소금 + IP + UA) 앞 16자. 소금은 UTC 날짜마다 새로 만들고
 * 날이 바뀌면 지난 소금을 지운다. 그래서 같은 날 안에서만 순방문자를 셀 수 있고,
 * 날짜를 넘겨 한 사람을 추적할 수 없다. 소금을 DB 에 두는 이유는 재시작해도 그날의
 * 순방문자가 두 번 세지지 않게 하려는 것이다.
 *
 * 원칙은 db.ts 와 같다: **페이지를 죽이지 않는다.** 집계에서 무엇이 실패해도 던지지 않는다.
 * 읽기는 scripts/visit-stats.mjs.
 */
import type { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";

export interface VisitInput {
  method: string;
  url: URL;
  headers: Headers;
  status: number;
  contentType: string | null;
  /** 프록시 헤더가 없을 때 쓸 소켓 주소. */
  clientAddress: string;
}

const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|curl|wget|python|httpx|go-http|java\/|okhttp|node-fetch|axios|headless|lighthouse|monitor|uptime/i;

/** UA 가 없거나 봇·스크립트·링크 미리보기면 true. */
export function isBot(ua: string | null): boolean {
  return !ua || BOT_RE.test(ua);
}

/**
 * 접속 주소. Caddy 는 신뢰하지 않는 클라이언트가 보낸 X-Forwarded-For 를 버리고 실제 접속 주소를
 * 넣으므로, 혹시 여러 값이어도 마지막(프록시가 붙인 것)을 쓴다.
 */
export function clientIp(headers: Headers, fallback: string): string {
  const xff = headers.get("x-forwarded-for");
  const last = xff?.split(",").map(s => s.trim()).filter(Boolean).pop();
  return last || fallback;
}

/** 외부 리퍼러의 호스트만. 자기 사이트·깨진 값·없음은 null. */
export function refHost(referer: string | null, selfHost: string): string | null {
  if (!referer) return null;
  try {
    const host = new URL(referer).hostname.toLowerCase();
    return host && host !== selfHost.toLowerCase() ? host : null;
  } catch {
    return null;
  }
}

/** ?utm_source= 를 소문자·[a-z0-9._-]·64자로 정리한다. 없으면 null. */
export function utmSource(url: URL): string | null {
  const v = (url.searchParams.get("utm_source") ?? "").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 64);
  return v || null;
}

function utcDay(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 10);
}

function daySalt(db: DatabaseSync, day: string): string {
  const row = db.prepare("SELECT salt FROM visit_salt WHERE day = ?").get(day) as { salt: string } | undefined;
  if (row) return row.salt;
  db.prepare("DELETE FROM visit_salt WHERE day <> ?").run(day);
  db.prepare("INSERT OR IGNORE INTO visit_salt (day, salt) VALUES (?, ?)").run(day, randomBytes(32).toString("hex"));
  return (db.prepare("SELECT salt FROM visit_salt WHERE day = ?").get(day) as { salt: string }).salt;
}

/** 세는 대상: 사람이 연 HTML 페이지의 GET 200. API·정적 파일·봇·프리페치는 뺀다. */
function countable(v: VisitInput): boolean {
  if (v.method !== "GET" || v.status !== 200) return false;
  if (!v.contentType?.toLowerCase().startsWith("text/html")) return false;
  if (v.url.pathname.startsWith("/api/")) return false;
  const purpose = v.headers.get("sec-purpose") ?? v.headers.get("purpose") ?? "";
  if (/prefetch|prerender/i.test(purpose)) return false;
  return !isBot(v.headers.get("user-agent"));
}

/** 조회 한 건을 남긴다. 남겼으면 true. 실패해도 던지지 않는다. */
export function trackVisit(db: DatabaseSync | null, v: VisitInput, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!db) return false;
  try {
    if (!countable(v)) return false;
    const day = utcDay(nowSec);
    const ua = v.headers.get("user-agent") ?? "";
    const visitor = createHash("sha256")
      .update(`${daySalt(db, day)}|${clientIp(v.headers, v.clientAddress)}|${ua}`)
      .digest("hex").slice(0, 16);
    db.prepare("INSERT INTO page_view (ts, day, path, ref_host, utm_source, visitor) VALUES (?, ?, ?, ?, ?, ?)")
      .run(nowSec, day, v.url.pathname.slice(0, 200), refHost(v.headers.get("referer"), v.url.hostname), utmSource(v.url), visitor);
    return true;
  } catch (e) {
    console.warn("[visits] 집계를 남기지 못했습니다:", e instanceof Error ? e.message : e);
    return false;
  }
}
