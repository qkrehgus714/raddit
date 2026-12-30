/**
 * 방문 집계 — 외부 분석 서비스·쿠키 없이 자체 이력 DB 에 페이지 조회를 남긴다.
 *
 * 남기는 것: 시각, 경로(쿼리 제외), 외부 리퍼러 호스트, utm_source, 화면 언어, 기기 종류, 방문자 해시.
 * 주요 동작(trackEvent): 종목 열기·탭 전환·차트 기간·공유의 이름과 값.
 * 남기지 않는 것: IP, User-Agent, 쿼리 전체, 쿠키.
 *
 * 방문자 해시 = sha256(그날 소금 + IP + UA) 앞 16자. 소금은 UTC 날짜마다 새로 만들고
 * 날이 바뀌면 지난 소금을 지운다. 그래서 같은 날 안에서만 순방문자를 셀 수 있고,
 * 날짜를 넘겨 한 사람을 추적할 수 없다. 소금을 DB 에 두는 이유는 재시작해도 그날의
 * 순방문자가 두 번 세지지 않게 하려는 것이다.
 *
 * 원칙은 db.ts 와 같다: **페이지를 죽이지 않는다.** 집계에서 무엇이 실패해도 던지지 않는다.
 * 읽기는 visitStats.mjs (오너 페이지 /owner · scripts/visit-stats.mjs).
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
  /** 보여 준 화면 언어 (응답의 Content-Language). */
  lang?: string | null;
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

/** 화면 크기가 아니라 UA 로 나눈 기기 종류. iPadOS 사파리는 데스크톱 UA 를 보내 desktop 으로 잡힌다. */
export function deviceOf(ua: string): "desktop" | "mobile" | "tablet" {
  if (/ipad|tablet|silk|kindle/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua))) return "tablet";
  return /mobi|iphone|ipod/i.test(ua) ? "mobile" : "desktop";
}

/**
 * 브라우저가 연 호스트(포트 제외). Astro 는 allowedDomains 를 안 정하면 url 을 localhost 로 만들므로
 * (Caddy 뒤 운영이 그렇다) Host 헤더를 먼저 본다 — 아니면 자기 사이트 리퍼러가 외부 유입으로 잡힌다.
 */
export function selfHost(headers: Headers, url: URL): string {
  try { return new URL(`http://${headers.get("host") || url.host}`).hostname; } catch { return url.hostname; }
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

export function utcDay(nowSec: number): string {
  return new Date(nowSec * 1000).toISOString().slice(0, 10);
}

function daySalt(db: DatabaseSync, day: string): string {
  const row = db.prepare("SELECT salt FROM visit_salt WHERE day = ?").get(day) as { salt: string } | undefined;
  if (row) return row.salt;
  db.prepare("DELETE FROM visit_salt WHERE day <> ?").run(day);
  db.prepare("INSERT OR IGNORE INTO visit_salt (day, salt) VALUES (?, ?)").run(day, randomBytes(32).toString("hex"));
  return (db.prepare("SELECT salt FROM visit_salt WHERE day = ?").get(day) as { salt: string }).salt;
}

/** 방문자 해시 — 같은 날·같은 IP·같은 UA 면 같다. */
function visitorHash(db: DatabaseSync, day: string, headers: Headers, clientAddress: string): string {
  return createHash("sha256")
    .update(`${daySalt(db, day)}|${clientIp(headers, clientAddress)}|${headers.get("user-agent") ?? ""}`)
    .digest("hex").slice(0, 16);
}

/** IPv6 는 한 사람이 /64 를 통째로 쓰므로 앞 네 묶음만 본다. IPv4 는 그대로. */
export function ipBlock(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.toLowerCase().split("%")[0]!.split("::");
  const h = head.split(":").filter(Boolean);
  const t = (tail ?? "").split(":").filter(Boolean);
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return full.slice(0, 4).map(g => g.replace(/^0+(?=.)/, "")).join(":");
}

/** 속도 제한용 해시 — UA 를 바꿔도 같은 값이 나오게 IP 만 섞는다. */
export function ipHash(db: DatabaseSync, day: string, headers: Headers, clientAddress: string): string {
  return createHash("sha256")
    .update(`${daySalt(db, day)}|ip|${ipBlock(clientIp(headers, clientAddress))}`)
    .digest("hex").slice(0, 16);
}

/** 세는 대상: 사람이 연 HTML 페이지의 GET 200. API·오너 페이지·정적 파일·봇·프리페치는 뺀다. */
function countable(v: VisitInput): boolean {
  if (v.method !== "GET" || v.status !== 200) return false;
  if (!v.contentType?.toLowerCase().startsWith("text/html")) return false;
  if (/^\/(api\/|owner(\/|$))/.test(v.url.pathname)) return false;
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
    db.prepare("INSERT INTO page_view (ts, day, path, ref_host, utm_source, visitor, lang, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(nowSec, day, v.url.pathname.slice(0, 200), refHost(v.headers.get("referer"), selfHost(v.headers, v.url)), utmSource(v.url),
        visitorHash(db, day, v.headers, v.clientAddress), v.lang === "ko" || v.lang === "en" ? v.lang : null, deviceOf(ua));
    return true;
  } catch (e) {
    console.warn("[visits] 집계를 남기지 못했습니다:", e instanceof Error ? e.message : e);
    return false;
  }
}

/** 받는 동작과 값의 모양. 여기 없는 이름·값은 버린다 — 아무 문자열이나 쌓이지 않게. */
const EVENTS: Record<string, RegExp> = {
  ticker_open: /^[A-Z0-9.\-]{1,12}$/,
  tab: /^(rank|signals|detail|list|grid)$/,
  range: /^(min|day|week|month|year)$/,
  share: /^(site|[A-Z0-9.\-]{1,12})$/,
};

/** 1분 창 속도 제한 — 한 사람 60건, 전체 1200건. 넘친 동작은 조용히 버린다(집계일 뿐이다). */
const EVENT_PER_IP = 60, EVENT_TOTAL = 1200;
let win = { minute: -1, total: 0, byIp: new Map<string, number>() };
export function resetEventLimit(): void { win = { minute: -1, total: 0, byIp: new Map() }; }

function allowEvent(key: string, nowSec: number): boolean {
  const minute = Math.floor(nowSec / 60);
  if (win.minute !== minute) win = { minute, total: 0, byIp: new Map() };
  const n = win.byIp.get(key) ?? 0;
  if (n >= EVENT_PER_IP || win.total >= EVENT_TOTAL) return false;
  win.byIp.set(key, n + 1);
  win.total++;
  return true;
}

/** 주요 동작 한 건을 남긴다. 남겼으면 true. 실패해도 던지지 않는다. */
export function trackEvent(
  db: DatabaseSync | null,
  e: { name: unknown; value: unknown; headers: Headers; clientAddress: string },
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  if (!db) return false;
  try {
    if (typeof e.name !== "string" || typeof e.value !== "string") return false;
    if (!Object.hasOwn(EVENTS, e.name) || !EVENTS[e.name]!.test(e.value)) return false;
    if (isBot(e.headers.get("user-agent"))) return false;
    const day = utcDay(nowSec);
    if (!allowEvent(ipHash(db, day, e.headers, e.clientAddress), nowSec)) return false;
    db.prepare("INSERT INTO ui_event (ts, day, name, value, visitor) VALUES (?, ?, ?, ?, ?)")
      .run(nowSec, day, e.name, e.value, visitorHash(db, day, e.headers, e.clientAddress));
    return true;
  } catch (err) {
    console.warn("[visits] 동작을 남기지 못했습니다:", err instanceof Error ? err.message : err);
    return false;
  }
}
