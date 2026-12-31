/**
 * 언급 출처 넘기기 — ApeWisdom 이 멈추면 다음 출처(Tradestie)로 간다. **기본은 꺼짐**
 * (`MENTION_FALLBACK=tradestie` 일 때만). 꺼져 있으면 up.fetchMentions 를 그대로 부르는 것과 같다.
 *
 * 두 출처의 횟수는 단위가 다르다. ApeWisdom 은 15개 서브레딧의 최근 24시간, Tradestie 는
 * r/wallstreetbets 댓글의 오늘 누적 상위 50종목이다(실측 2026-12: 총량 약 1/10). 그래서
 *  - 어느 출처 값인지 항상 함께 돌려준다 (MentionSourceInfo)
 *  - mention_snap(ApeWisdom 이력)에는 절대 섞어 쓰지 않는다. 따로 mention_alt_snap 에 쌓는다
 *  - 급증 판정의 평소값도 같은 출처의 지난 평일로만 낸다 (tradestieBaseline)
 *
 * Tradestie 사용 조건: 출처 표시와 tradestie.com 링크. 화면 안내 줄에 넣는다(Dashboard.tsx).
 */
import type { DatabaseSync } from "node:sqlite";
import { TtlCache } from "./cache";
import { getDb } from "./db";
import { historyCollectEnabled, hourBucket, nextDelayMs } from "./history";
import { etDay } from "./tz";
import * as up from "./upstream";
import type { MentionItem } from "./upstream";

export type MentionSourceId = "apewisdom" | "tradestie";
export interface MentionSourceInfo {
  id: MentionSourceId;
  /** ApeWisdom 에 생긴 문제. 정상이면 null. id 가 apewisdom 인데 값이 있으면 대신할 출처도 없었던 것 */
  reason: "error" | "empty" | "frozen" | null;
  /** 값이 굳기 시작한 시각(epoch sec). frozen 일 때만 */
  since: number | null;
  /** 다음 출처의 값이 마지막으로 바뀐 것을 본 시각(epoch sec). 바뀌는 것을 아직 못 봤으면 null */
  updated: number | null;
}
export const APEWISDOM_OK: MentionSourceInfo = { id: "apewisdom", reason: null, since: null, updated: null };

/**
 * 전체 목록이 이만큼 똑같으면 굳은 것으로 본다. 정상일 때는 매시간 바뀐다 —
 * 12-04~12-30 정시 스냅샷 504개에서 상위 50이 직전과 같은 적이 한 번도 없었다.
 */
export const FROZEN_SEC = 3 * 3600;
/** 다음 출처도 이만큼 그대로면 쓰지 않는다. 밤에는 몇 시간씩 멈춰 있고, 주말에도 하루 한 번은 바뀐다 */
const ALT_STOPPED_SEC = 24 * 3600;
/** Tradestie 가 대신할 수 있는 필터. r/wallstreetbets 만 세므로 다른 서브레딧·코인은 못 한다 */
const ALT_FILTERS = new Set(["all-stocks", "wallstreetbets"]);
const BASELINE_WEEKDAYS = 7;
const MIN_BASELINE_DAYS = 3;
const TRADESTIE_URL = "https://tradestie.com/v1/apps/reddit";

export function fallbackEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.MENTION_FALLBACK === "tradestie";
}

// ── Tradestie ──

export function parseTradestie(raw: unknown): MentionItem[] {
  if (!Array.isArray(raw)) throw new Error("Tradestie 응답이 목록이 아닙니다");
  const seen = new Map<string, number>();
  for (const r of raw) {
    const t = r?.ticker, n = r?.no_of_comments;
    if (typeof t !== "string" || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(t) || !Number.isInteger(n) || n <= 0) continue;
    if (!seen.has(t)) seen.set(t, n);
  }
  return [...seen].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([ticker, mentions], i) => ({ rank: i + 1, ticker, mentions, upvotes: null }));
}

/** 문서는 15분마다라지만 실측(2026-12-30)은 몇 시간에 한 번 바뀌었다 — 10분 캐시면 충분하다 */
let todayCache = new TtlCache<MentionItem[]>(600_000, 0, 1, 0);
/** 끝난 날은 바뀌지 않으므로 받은 날은 다시 받지 않는다 */
const dayCache = new Map<string, MentionItem[]>();

async function fetchTradestie(day?: string): Promise<MentionItem[]> {
  const res = await fetch(day ? `${TRADESTIE_URL}?date=${day}` : TRADESTIE_URL, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`업스트림 응답 ${res.status} (tradestie.com)`);
  return parseTradestie(await res.json());
}

const fetchToday = () => todayCache.getOrCompute("today", () => fetchTradestie());

async function fetchDay(day: string): Promise<MentionItem[]> {
  const hit = dayCache.get(day);
  if (hit) return hit;
  if (dayCache.size) await new Promise(r => setTimeout(r, 1_000)); // 연달아 부르지 않는다
  const items = await fetchTradestie(day);
  dayCache.set(day, items);
  while (dayCache.size > 20) dayCache.delete(dayCache.keys().next().value!);
  return items;
}

/**
 * 오늘보다 앞선 평일, 최근 순. 오늘은 미국 동부 날짜로 본다 — 원천도 UTC 자정이 지난
 * 뒤까지 전날에 더한다(실측 2026-12-31 00:37 UTC).
 */
export function priorWeekdays(nowMs: number, n: number): string[] {
  const out: string[] = [];
  let d = Date.parse(`${etDay(Math.floor(nowMs / 1000))}T00:00:00Z`);
  while (out.length < n) {
    d -= 86_400_000;
    const wd = new Date(d).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(new Date(d).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Tradestie 평소값 — 지난 평일 하루 전체의 평균. 오늘 누적과 견주므로 이른 시간에는 급증이
 * 늦게 잡힐 뿐, 없는 급증이 생기지는 않는다.
 */
export async function tradestieBaseline(
  nowMs: number = Date.now(), fetchOne: (day: string) => Promise<MentionItem[]> = fetchDay,
): Promise<{ snapCount: number; days: number; byTicker: Map<string, number> }> {
  const sums = new Map<string, number>();
  let days = 0;
  for (const day of priorWeekdays(nowMs, BASELINE_WEEKDAYS)) {
    const items = await fetchOne(day);
    if (!items.length) continue; // 휴장 등으로 집계가 없는 날
    days++;
    for (const it of items) sums.set(it.ticker, (sums.get(it.ticker) ?? 0) + it.mentions);
  }
  if (days < MIN_BASELINE_DAYS) throw new Error(`Tradestie 평소값을 낼 날이 부족합니다 (${days}일)`);
  return { snapCount: days * 24, days, byTicker: new Map([...sums].map(([t, s]) => [t, s / days])) };
}

// ── 출처 고르기 ──

export interface SourceDeps {
  primary: (filter: string, market: "stocks" | "crypto") => Promise<MentionItem[]>;
  alternate: () => Promise<MentionItem[]>;
  enabled: boolean;
  nowMs: number;
}
export interface ResolvedMentions { items: MentionItem[]; source: MentionSourceInfo }

/** 전체 목록(all-stocks)의 마지막 모습과 그 모습을 처음 본 시각 */
let seen: { sig: string; at: number; last: number } | null = null;

/** 다음 출처의 마지막 모습. at 은 처음 본 시각, changed 는 바뀌는 순간을 봤는지 */
let altSeen: { sig: string; at: number; last: number; changed: boolean } | null = null;

/** 테스트 전용 */
export function _resetMentionSource(): void {
  altSeen = null;
  seen = null;
  dayCache.clear();
  todayCache = new TtlCache<MentionItem[]>(600_000, 0, 1, 0);
}

export async function resolveMentions(
  filter: string, market: "stocks" | "crypto" = "stocks", over: Partial<SourceDeps> = {},
): Promise<ResolvedMentions> {
  const d: SourceDeps = { primary: up.fetchMentions, alternate: fetchToday, enabled: fallbackEnabled(), nowMs: Date.now(), ...over };
  if (!d.enabled || market !== "stocks") return { items: await d.primary(filter, market), source: APEWISDOM_OK };

  const nowSec = Math.floor(d.nowMs / 1000);
  let items: MentionItem[] | null = null;
  let error: unknown;
  let reason: MentionSourceInfo["reason"] = null;
  try {
    items = await d.primary(filter, market);
    if (filter === "all-stocks") {
      if (!items.length) reason = "empty";
      const sig = items.slice(0, 50).map(i => `${i.ticker}:${i.mentions}:${i.upvotes}`).sort().join();
      seen = seen?.sig === sig ? { ...seen, last: nowSec } : { sig, at: nowSec, last: nowSec };
    }
    // 다른 필터도 원천은 같다. 작은 서브레딧은 원래 잘 안 바뀌므로 판단은 전체 목록으로만 한다
    if (!reason && seen && seen.last - seen.at >= FROZEN_SEC) reason = "frozen";
  } catch (e) {
    error = e;
    reason = "error";
  }
  if (!reason) return { items: items!, source: APEWISDOM_OK };

  const since = reason === "frozen" ? seen!.at : null;
  if (ALT_FILTERS.has(filter)) {
    try {
      const alt = await d.alternate();
      // 공유 캐시라 호출자마다 복사본을 준다 (up.fetchMentions 와 같은 약속)
      const sig = alt.map(i => `${i.ticker}:${i.mentions}`).join();
      // 두 시간 넘게 안 봤으면 그 사이 언제 바뀌었는지 알 수 없다
      if (altSeen?.sig !== sig) altSeen = { sig, at: nowSec, last: nowSec, changed: altSeen != null && nowSec - altSeen.last <= 7200 };
      altSeen.last = nowSec;
      if (alt.length && nowSec - altSeen.at < ALT_STOPPED_SEC) {
        return { items: alt.map(i => ({ ...i })), source: { id: "tradestie", reason, since, updated: altSeen.changed ? altSeen.at : null } };
      }
    } catch (e) {
      console.warn("[mentions] Tradestie 도 실패:", e instanceof Error ? e.message : e);
    }
  }
  if (!items) throw error;
  return { items, source: { id: "apewisdom", reason, since, updated: null } };
}

// ── 따로 쌓기 (mention_alt_snap) ──

export async function collectAlt(
  db: DatabaseSync, fetchItems: () => Promise<MentionItem[]> = fetchToday, nowMs: number = Date.now(),
): Promise<number> {
  const items = await fetchItems();
  const ts = hourBucket(nowMs);
  const stmt = db.prepare("INSERT OR REPLACE INTO mention_alt_snap (source, ts, ticker, rank, mentions) VALUES ('tradestie', ?, ?, ?, ?)");
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM mention_alt_snap WHERE source = 'tradestie' AND ts = ?").run(ts);
    for (const it of items) stmt.run(ts, it.ticker, it.rank, it.mentions);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return items.length;
}

/** 매시 수집 — 멱등. 출처 넘기기와 이력 수집(HISTORY_COLLECT=1)이 모두 켜진 환경에서만 돈다. */
export function ensureAltCollect(): void {
  const g = globalThis as { __radditAltCollect?: boolean };
  if (g.__radditAltCollect || !fallbackEnabled() || !historyCollectEnabled()) return;
  if (!getDb()) return;
  g.__radditAltCollect = true;
  let fails = 0;
  const tick = async () => {
    try {
      console.log(`[mentions] Tradestie ${await collectAlt(getDb()!)}종목 저장`);
      fails = 0;
    } catch (e) {
      fails++;
      console.warn(`[mentions] Tradestie 수집 실패 (${fails}연속):`, e instanceof Error ? e.message : e);
    }
    setTimeout(tick, nextDelayMs(fails, Date.now())).unref?.();
  };
  setTimeout(tick, 20_000).unref?.();
}
