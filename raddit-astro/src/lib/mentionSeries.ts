/**
 * 한 종목의 시간별 레딧 언급 시계열 (#187) — 상세 가격 차트에 겹쳐 그린다.
 *
 * /api/mention-history 는 지도용이라 상위 60종목·72시간만 준다. 가격 차트는 일·주봉까지
 * 그리므로 저장된 이력 전체(상한 days)를 한 종목에 대해 준다.
 *
 * 평소(기준선)는 mentionHistory·signals.loadBaseline 과 같은 규칙이다: 7일 창
 * [ts−7일, ts−1일) 의 시간 스냅샷이 48개 이상이면 그 평균(목록 밖이던 시각 0),
 * 아니면 24시간 전 값. 프레임마다 SQL 을 돌리지 않고 누적합 한 번으로 계산한다.
 *
 * 읽기만 한다 — 운영은 dev 이력 DB 를 읽기 전용으로 연다(RADDIT_HISTORY_DB_PATH).
 */
import type { DatabaseSync } from "node:sqlite";
import { SIGNAL, baselineWindow } from "./signals";

export interface MentionSeries {
  ticker: string;
  K: number;
  /** 첫 프레임 ts(초), 이력이 없으면 null */
  since: number | null;
  /** 시간 스냅샷 ts(초), 오름차순 — 그 종목이 목록 밖이던 시각도 들어 있다 */
  t: number[];
  /** 그 시각 24시간 언급 — 목록 밖이면 null */
  m: Array<number | null>;
  /** 평소(기준선), 소수 1자리 — m 이 null 이면 null */
  b: Array<number | null>;
}

export const MENTION_SERIES = {
  /** 응답 상한 — 1년이면 8,760 프레임 */
  DAYS: 365,
  CACHE_TICKERS: 32,
} as const;

const round1 = (v: number) => Math.round(v * 10) / 10;

function empty(ticker: string): MentionSeries {
  return { ticker, K: SIGNAL.K, since: null, t: [], m: [], b: [] };
}

/** a(오름차순)에서 x 이상인 첫 인덱스 */
function lowerBound(a: number[], x: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}

export function buildMentionSeries(db: DatabaseSync, ticker: string, opts: { days?: number } = {}): MentionSeries {
  const tk = ticker.toUpperCase();
  const days = opts.days ?? MENTION_SERIES.DAYS;
  const lastRow = db.prepare("SELECT MAX(ts) AS t FROM mention_snap").get() as { t: number | null };
  const last = Number(lastRow.t ?? 0);
  if (!last) return empty(tk);
  const first = last - days * 86_400;
  const [winFrom] = baselineWindow(first);

  // 기준선 창까지 포함한 모든 스냅샷 시각 (종목과 무관 — 창 안 스냅샷 수가 분모)
  const stamps = (db.prepare("SELECT DISTINCT ts FROM mention_snap WHERE ts >= ? AND ts <= ? ORDER BY ts")
    .all(winFrom, last) as Array<{ ts: number }>).map(r => Number(r.ts));
  const at = new Map(stamps.map((t, i) => [t, i]));
  const mAt: Array<number | null> = Array(stamps.length).fill(null);
  const m24At: Array<number | null> = Array(stamps.length).fill(null);
  const rows = db.prepare(
    "SELECT ts, mentions, mentions_24h_ago AS m24 FROM mention_snap WHERE ticker = ? AND ts >= ? AND ts <= ?",
  ).iterate(tk, winFrom, last) as Iterable<{ ts: number; mentions: number; m24: number | null }>;
  for (const r of rows) {
    const i = at.get(Number(r.ts));
    if (i == null) continue;
    mAt[i] = Number(r.mentions);
    m24At[i] = r.m24 == null ? null : Number(r.m24);
  }
  // 누적합: pre[i] = stamps[0..i) 의 언급 합 (목록 밖 0)
  const pre = new Float64Array(stamps.length + 1);
  for (let i = 0; i < stamps.length; i++) pre[i + 1] = pre[i] + (mAt[i] ?? 0);

  const out = empty(tk);
  for (let i = lowerBound(stamps, first); i < stamps.length; i++) {
    const ts = stamps[i];
    const m = mAt[i];
    out.t.push(ts);
    out.m.push(m);
    if (m == null) { out.b.push(null); continue; }
    const [from, to] = baselineWindow(ts);
    const a = lowerBound(stamps, from), z = lowerBound(stamps, to);
    const n = z - a;
    const b = n >= SIGNAL.MIN_BASELINE_SNAPS ? (pre[z] - pre[a]) / n : (m24At[i] ?? 0);
    out.b.push(round1(b));
  }
  out.since = out.t[0] ?? null;
  return out;
}

// ── 캐시: 종목별 응답. 이력은 정시에 한 번 쌓이므로 최신 ts 가 같으면 그대로 쓴다. ──

const cache = new Map<string, { lastTs: number; value: MentionSeries }>();

export function _resetMentionSeriesCache(): void {
  cache.clear();
}

export function getMentionSeries(db: DatabaseSync | null, ticker: string): MentionSeries {
  const tk = ticker.toUpperCase();
  if (!db) return empty(tk);
  const lastTs = Number((db.prepare("SELECT MAX(ts) AS t FROM mention_snap").get() as { t: number | null }).t ?? 0);
  if (!lastTs) return empty(tk);
  const hit = cache.get(tk);
  if (hit && hit.lastTs === lastTs) {
    cache.delete(tk); cache.set(tk, hit); // 최근 사용 순서 갱신
    return hit.value;
  }
  const value = buildMentionSeries(db, tk);
  cache.set(tk, { lastTs, value });
  while (cache.size > MENTION_SERIES.CACHE_TICKERS) cache.delete(cache.keys().next().value!);
  return value;
}
