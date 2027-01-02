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
import { etCloseUtc } from "./mentionOverlay";
import { marketFactors } from "./marketFactors";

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
  /** 이력 시작 전 "보관소 추정" (#199) — 백필·보정이 끝난 종목만, 아니면 null */
  est: MentionEstimate | null;
  /** 마지막 정시 스냅샷의 레딧 순위 — 그 시각 목록에 없었으면 null (상세 '레딧 지금', B1) */
  rank: number | null;
}

/**
 * 보관소 추정 (#199). raddit-reddit/backfill.py 가 Arctic Shift 에서 받은 시간별 언급을
 * 평일 장 마감(16:00 ET) 직전 24시간으로 합하고, 겹침 구간에서 구한 종목별 비율을 곱한다.
 * ApeWisdom 굴러가는 24시간 값과 같은 축에 그리되 실측이 아니므로 점선으로 구분한다.
 */
export interface MentionEstimate {
  source: string;
  /** ApeWisdom / 보관소 — 겹침 구간 정시 스냅샷 비율의 중앙값 */
  ratio: number;
  /** 겹침 구간 상관 */
  corr: number;
  /** ApeWisdom 이력 시작(초). 추정은 이 전까지만 */
  until: number;
  /** 평일 장 마감 시각(초), 오름차순 */
  t: number[];
  /** 그 마감 직전 24시간 보관소 언급 × ratio, 소수 1자리. 그 24시간을 다 받지 못했으면 null(빈 칸) */
  m: Array<number | null>;
  /** 청크를 다 받고 보정까지 끝났는가(ready). false 면 받는 중 — 잠정 비율·상관, 못 받은 날은 빈 칸 */
  complete: boolean;
}

/** backfill.py MIN_CORR — 받는 중(partial·pending)인 종목은 잠정 상관이 이 이상일 때만 그린다 */
const BACKFILL_MIN_CORR = 0.6;
/** backfill.py SUBS × KINDS(9 서브레딧 × 글·댓글) — 하루가 "다 받음"이려면 이만큼의 조합이 모두 그 시간을 덮어야 한다 */
const BACKFILL_COMBOS = 18;

export const MENTION_SERIES = {
  /** 응답 상한 — 1년이면 8,760 프레임 */
  DAYS: 365,
  CACHE_TICKERS: 32,
} as const;

const round1 = (v: number) => Math.round(v * 10) / 10;

function empty(ticker: string): MentionSeries {
  return { ticker, K: SIGNAL.K, since: null, t: [], m: [], b: [], est: null, rank: null };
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
  // 시장 보정 (B2): 평소 × 그 시각 시장 배수 — 지도·신호와 같은 평소
  const factors = marketFactors(db);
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
    out.b.push(round1(b * (factors.get(ts) ?? 1)));
  }
  out.since = out.t[0] ?? null;
  const rk = db.prepare("SELECT rank FROM mention_snap WHERE ticker = ? AND ts = ?").get(tk, last) as { rank: number } | undefined;
  out.rank = rk ? Number(rk.rank) : null;
  out.est = buildEstimate(db, tk);
  return out;
}

/**
 * 백필 테이블이 없거나(백필 전·다른 환경) 그 종목이 보정을 통과하지 않았으면 null.
 * 보정 행과 시간별 자료는 한 읽기 트랜잭션에서 본다 — 그 사이 백필이 원문 방식으로 바꾸며 자료를 지우면
 * 옛 비율에 빈 시간별 자료가 섞여 0 추정선이 나온다(WAL 스냅샷은 트랜잭션의 첫 읽기에서 고정된다).
 */
export function buildEstimate(db: DatabaseSync, ticker: string): MentionEstimate | null {
  let began = false;
  try { db.exec("BEGIN"); began = true; } catch { /* 이미 트랜잭션 안 — 그 스냅샷을 쓴다 */ }
  try {
    return readEstimate(db, ticker);
  } finally {
    if (began) db.exec("COMMIT");
  }
}

function readEstimate(db: DatabaseSync, ticker: string): MentionEstimate | null {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mention_backfill'").get();
  if (!has) return null;
  const row = db.prepare(
    "SELECT source, status, ratio, corr, est_from AS f, hist_start AS u FROM mention_backfill " +
    "WHERE ticker = ? AND ratio > 0 AND est_from IS NOT NULL AND hist_start IS NOT NULL " +
    "AND (status = 'ready' OR (status IN ('partial', 'pending') AND corr >= ?))",
  ).get(ticker, BACKFILL_MIN_CORR) as { source: string; status: string; ratio: number; corr: number; f: number; u: number } | undefined;
  if (!row) return null;
  const from = Number(row.f), until = Number(row.u), ratio = Number(row.ratio);
  const complete = row.status === "ready";
  const covered = complete ? () => true : chunkCoverage(db, ticker);
  const hours = new Map<number, number>();
  for (const r of db.prepare(
    "SELECT ts, SUM(n) AS n FROM mention_backfill_hour WHERE ticker = ? AND ts >= ? AND ts < ? GROUP BY ts",
  ).iterate(ticker, from, until) as Iterable<{ ts: number; n: number }>) hours.set(Number(r.ts), Number(r.n));
  const est: MentionEstimate = { source: row.source, ratio, corr: Number(row.corr), until, t: [], m: [], complete };
  for (let day = Math.floor(from / 86_400) * 86_400; day < until; day += 86_400) {
    const d = new Date(day * 1000);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const close = etCloseUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    if (close - 86_400 < from || close > until) continue;
    est.t.push(close);
    if (!covered(close - 86_400, close)) { est.m.push(null); continue; } // 못 받은 시간 — 0 이 아니라 빈 칸
    let sum = 0;
    for (let h = close - 86_400; h < close; h += 3600) sum += hours.get(h) ?? 0;
    est.m.push(round1(sum * ratio));
  }
  return est.m.some(v => v != null) ? est : null;
}

/** 받은 청크(mention_backfill_chunk)로 [a, b) 를 모든 서브레딧·종류가 덮는지 — backfill.py coverage() 와 같은 규칙 */
function chunkCoverage(db: DatabaseSync, ticker: string): (a: number, b: number) => boolean {
  const spans = new Map<string, Array<[number, number]>>();
  for (const r of db.prepare(
    "SELECT sub, kind, after, before FROM mention_backfill_chunk WHERE ticker = ? ORDER BY sub, kind, after",
  ).iterate(ticker) as Iterable<{ sub: string; kind: string; after: number; before: number }>) {
    const key = `${r.sub}|${r.kind}`;
    const lst = spans.get(key) ?? [];
    const a = Number(r.after), b = Number(r.before);
    if (lst.length && a <= lst[lst.length - 1][1]) lst[lst.length - 1][1] = Math.max(lst[lst.length - 1][1], b);
    else lst.push([a, b]);
    spans.set(key, lst);
  }
  return (a, b) => spans.size >= BACKFILL_COMBOS && [...spans.values()].every(lst => lst.some(([x, y]) => x <= a && b <= y));
}

// ── 캐시: 종목별 응답. 이력은 정시에 한 번 쌓이므로 최신 ts 가 같으면 그대로 쓴다. ──

const cache = new Map<string, { stamp: string; value: MentionSeries }>();

export function _resetMentionSeriesCache(): void {
  cache.clear();
}

/** 그 종목 백필 행의 상태·갱신 시각 — 테이블이 없으면 빈 문자열 */
function backfillStamp(db: DatabaseSync, ticker: string): string {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mention_backfill'").get();
  if (!has) return "";
  const r = db.prepare("SELECT status, updated_at AS u FROM mention_backfill WHERE ticker = ?").get(ticker) as
    { status: string; u: number | null } | undefined;
  return r ? `${r.status}@${r.u ?? 0}` : "";
}

export function getMentionSeries(db: DatabaseSync | null, ticker: string): MentionSeries {
  const tk = ticker.toUpperCase();
  if (!db) return empty(tk);
  const lastTs = Number((db.prepare("SELECT MAX(ts) AS t FROM mention_snap").get() as { t: number | null }).t ?? 0);
  if (!lastTs) return empty(tk);
  // 백필(#199)은 정시 스냅샷과 따로 끝난다 — 그 종목 백필 행이 바뀌어도 다시 계산한다
  const stamp = `${lastTs}:${backfillStamp(db, tk)}`;
  const hit = cache.get(tk);
  if (hit && hit.stamp === stamp) {
    cache.delete(tk); cache.set(tk, hit); // 최근 사용 순서 갱신
    return hit.value;
  }
  const value = buildMentionSeries(db, tk);
  cache.set(tk, { stamp, value });
  while (cache.size > MENTION_SERIES.CACHE_TICKERS) cache.delete(cache.keys().next().value!);
  return value;
}
