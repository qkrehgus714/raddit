/**
 * 언급 지도용 72시간 이력 (#174).
 *
 * 이력 DB 의 시간별 언급 스냅샷(mention_snap)에서 프레임마다 "지금 언급 · 평소 · 순위 · 등급"을
 * 계산한다. 판정은 signals.ts 의 judgeSurge·holdLevel·기준선 규칙을 그대로 쓴다 — 지도에서
 * ×3 선을 넘는 순간과 신호 목록이 켜지는 순간이 같아야 하기 때문이다.
 *
 * 읽기만 한다. 운영은 dev 이력 DB 를 읽기 전용으로 열어 쓰므로(RADDIT_HISTORY_DB_PATH)
 * 여기서 쓰기 쿼리를 하나라도 내면 운영에서 바로 실패한다.
 *
 * 메모리: 서버가 빠듯해서 행 배열을 통째로 들지 않는다. 종목 후보는 GROUP BY 한 번,
 * 기준선은 프레임마다 SUM 한 번이고, 결과는 응답 하나만 캐시한다(최신 ts 가 키).
 *
 * 서버 신호와 다른 점(알고 받아들인 것): ETF 를 '조기'에서 빼는 규칙은 시세가 있어야 해서
 * 여기 없다. 히스테리시스는 72시간 창 첫 프레임에서 이전 등급 없이 시작한다.
 */
import type { DatabaseSync } from "node:sqlite";
import { SIGNAL, baselineWindow, holdLevel, judgeSurge, type Level } from "./signals";
import { marketFactors } from "./marketFactors";

export interface MentionHistory {
  /** 시간 스냅샷 ts(초), 오름차순 */
  frames: number[];
  /** 프레임별 기준선 모드와 창 안 스냅샷 수 */
  baseline: Array<["7d" | "24h", number]>;
  tickers: string[];
  /** 지금 24시간 언급 — 그 시각 목록에 없었으면 null */
  m: Record<string, Array<number | null>>;
  /** 평소(기준선), 소수 1자리 */
  b: Record<string, Array<number | null>>;
  /** 레딧 순위 */
  r: Record<string, Array<number | null>>;
  /** 프레임별 등급 한 글자: s=강 u=급증 w=관찰 -=없음 */
  lv: Record<string, string>;
  K: number;
  /** tickers 중 $5 미만(이력 창 안 마지막 저장 가격) — 지도 '소형주만' 보기용 (F1) */
  small?: string[];
}

export const HISTORY_MAP = {
  FRAMES: 72,
  MAX_TICKERS: 60,
  /** 상한 중 $5 미만 종목에 남겨 두는 자리 (F1) — 언급 수로만 자르면 대형주·ETF 가 다 차지한다 */
  SMALL_SLOTS: 20,
  /** 소형주 기준 가격 — 언급 순위 탭 기본 필터와 같은 선 */
  SMALL_PRICE: 5,
  /** 72시간 중 최대 언급이 이 아래인 종목은 그리지 않는다 (관찰 하한 = 5) */
  MIN_PEAK: SIGNAL.LEVELS.watch.minM,
} as const;

const LV_CODE: Record<Level, string> = { strong: "s", surge: "u", watch: "w" };

export function emptyHistory(): MentionHistory {
  return { frames: [], baseline: [], tickers: [], m: {}, b: {}, r: {}, lv: {}, K: SIGNAL.K, small: [] };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export function buildMentionHistory(
  db: DatabaseSync,
  opts: { frames?: number; maxTickers?: number; minPeak?: number } = {},
): MentionHistory {
  const nFrames = opts.frames ?? HISTORY_MAP.FRAMES;
  const maxTickers = opts.maxTickers ?? HISTORY_MAP.MAX_TICKERS;
  const minPeak = opts.minPeak ?? HISTORY_MAP.MIN_PEAK;

  // 최신 기준 nFrames 시간 안에서 최대 nFrames 개 — 수집 공백이 있으면 72개보다 적다(공백을 메우지 않는다)
  const frames = (db.prepare(
    "SELECT DISTINCT ts FROM mention_snap WHERE ts > (SELECT MAX(ts) FROM mention_snap) - ? ORDER BY ts DESC LIMIT ?",
  ).all(nFrames * 3600, nFrames) as Array<{ ts: number }>).map(r => Number(r.ts)).reverse();
  if (!frames.length) return emptyHistory();
  const first = frames[0], last = frames[frames.length - 1];

  // 1) 후보: 창 안 최대 언급 ≥ minPeak (잡음 티커 제외)
  const peaks = (db.prepare(
    "SELECT ticker, MAX(mentions) AS peak FROM mention_snap WHERE ts >= ? AND ts <= ? GROUP BY ticker HAVING MAX(mentions) >= ?",
  ).all(first, last, minPeak) as Array<{ ticker: string; peak: number }>)
    .filter(p => !SIGNAL.NOISE_TICKERS.has(p.ticker));
  if (!peaks.length) return { ...emptyHistory(), frames, baseline: frames.map(() => ["24h", 0]) };
  const cand = peaks.map(p => p.ticker);
  const idx = new Map(frames.map((t, i) => [t, i]));

  // 2) 후보의 창 안 행 — (ticker, ts) 인덱스를 탄다. 후보 수 × 프레임 수 이하.
  const ph = cand.map(() => "?").join(",");
  const N = frames.length;
  const mArr = new Map<string, Array<number | null>>();
  const rArr = new Map<string, Array<number | null>>();
  const m24 = new Map<string, Array<number | null>>();
  for (const t of cand) { mArr.set(t, Array(N).fill(null)); rArr.set(t, Array(N).fill(null)); m24.set(t, Array(N).fill(null)); }
  const rows = db.prepare(
    `SELECT ts, ticker, rank, mentions, mentions_24h_ago AS m24 FROM mention_snap WHERE ts >= ? AND ts <= ? AND ticker IN (${ph})`,
  ).iterate(first, last, ...cand) as Iterable<{ ts: number; ticker: string; rank: number; mentions: number; m24: number | null }>;
  for (const row of rows) {
    const i = idx.get(Number(row.ts));
    if (i == null) continue;
    mArr.get(row.ticker)![i] = Number(row.mentions);
    rArr.get(row.ticker)![i] = Number(row.rank);
    m24.get(row.ticker)![i] = row.m24 == null ? null : Number(row.m24);
  }

  // 3) 프레임별 기준선 — signals.loadBaseline 과 같은 창·같은 평균 (목록에 없던 시각 0)
  const cntStmt = db.prepare("SELECT COUNT(DISTINCT ts) AS n FROM mention_snap WHERE ts >= ? AND ts < ?");
  const sumStmt = db.prepare(
    `SELECT ticker, SUM(mentions) AS s FROM mention_snap WHERE ts >= ? AND ts < ? AND ticker IN (${ph}) GROUP BY ticker`,
  );
  const bArr = new Map<string, Array<number | null>>();
  for (const t of cand) bArr.set(t, Array(N).fill(null));
  const baseline: Array<["7d" | "24h", number]> = [];
  // 시장 보정 (B2): 평소 × 그 시각 시장 배수 — 실시간 판정·상세 언급선과 같은 값
  const factors = marketFactors(db);
  frames.forEach((ts, i) => {
    const f = factors.get(ts) ?? 1;
    const [from, to] = baselineWindow(ts);
    const n = Number((cntStmt.get(from, to) as { n: number }).n);
    const use7d = n >= SIGNAL.MIN_BASELINE_SNAPS;
    baseline.push([use7d ? "7d" : "24h", n]);
    const sums = new Map<string, number>();
    if (use7d) for (const s of sumStmt.all(from, to, ...cand) as Array<{ ticker: string; s: number }>) sums.set(s.ticker, Number(s.s));
    for (const t of cand) {
      if (mArr.get(t)![i] == null) continue;
      bArr.get(t)![i] = (use7d ? (sums.get(t) ?? 0) / n : (m24.get(t)![i] ?? 0)) * f;
    }
  });

  // 4) 등급 — 서버 폴러처럼 프레임 순서대로 히스테리시스
  const lvStr = new Map<string, string>();
  for (const t of cand) {
    let prev: Level | null = null, s = "";
    const ms = mArr.get(t)!, bs = bArr.get(t)!;
    for (let i = 0; i < N; i++) {
      const M = ms[i], B = bs[i];
      if (M == null || B == null) { prev = null; s += "-"; continue; }
      const v = judgeSurge(M, B, { wordTicker: SIGNAL.WORD_TICKERS.has(t) });
      prev = holdLevel(prev, v, M, B);
      s += prev ? LV_CODE[prev] : "-";
    }
    lvStr.set(t, s);
  }

  // 5) 상한 — $5 미만 종목에 SMALL_SLOTS 자리를 먼저 남기고(창 안 최대 배수 순, F1),
  //    나머지는 한 번이라도 신호(관찰 포함)였던 종목 먼저, 다음은 최대 언급 순
  const peakOf = new Map(peaks.map(p => [p.ticker, Number(p.peak)]));
  const signalled = (t: string) => /[suw]/.test(lvStr.get(t)!);
  const priceRows = db.prepare(
    `SELECT ticker, price, MAX(ts) AS t FROM quote_snap WHERE ts >= ? AND ts <= ? AND ticker IN (${ph}) GROUP BY ticker`,
  ).all(first, last, ...cand) as Array<{ ticker: string; price: number | null }>;
  const smallSet = new Set(priceRows.filter(r => r.price != null && Number(r.price) < HISTORY_MAP.SMALL_PRICE).map(r => r.ticker));
  const maxRatio = (t: string) => {
    let best = 0;
    const ms = mArr.get(t)!, bs = bArr.get(t)!;
    for (let i = 0; i < N; i++) {
      const M = ms[i], B = bs[i];
      if (M == null || B == null || M < minPeak) continue;
      best = Math.max(best, (M + SIGNAL.K) / (B + SIGNAL.K));
    }
    return best;
  };
  const smallSlots = Math.min(HISTORY_MAP.SMALL_SLOTS, maxTickers);
  const smallPick = [...cand].filter(t => smallSet.has(t))
    .map(t => [t, maxRatio(t)] as const)
    .sort((a, b) => b[1] - a[1] || peakOf.get(b[0])! - peakOf.get(a[0])! || a[0].localeCompare(b[0]))
    .slice(0, smallSlots).map(([t]) => t);
  const picked = new Set(smallPick);
  const rest = [...cand].filter(t => !picked.has(t)).sort((a, b) =>
    Number(signalled(b)) - Number(signalled(a)) || peakOf.get(b)! - peakOf.get(a)! || a.localeCompare(b),
  ).slice(0, maxTickers - smallPick.length);
  const tickers = [...rest, ...smallPick];

  const out = emptyHistory();
  out.frames = frames;
  out.baseline = baseline;
  out.tickers = tickers;
  out.small = tickers.filter(t => smallSet.has(t));
  for (const t of tickers) {
    out.m[t] = mArr.get(t)!;
    out.b[t] = bArr.get(t)!.map(v => v == null ? null : round1(v));
    out.r[t] = rArr.get(t)!;
    out.lv[t] = lvStr.get(t)!;
  }
  return out;
}

// ── 캐시: 응답 하나. 이력은 정시에 한 번 쌓이므로 최신 ts 가 같으면 그대로 쓴다. ──

let cache: { lastTs: number; value: MentionHistory } | null = null;

export function _resetMentionHistoryCache(): void {
  cache = null;
}

export function getMentionHistory(db: DatabaseSync | null): MentionHistory {
  if (!db) return emptyHistory();
  const lastTs = Number((db.prepare("SELECT MAX(ts) AS t FROM mention_snap").get() as { t: number | null }).t ?? 0);
  if (!lastTs) return emptyHistory();
  if (cache && cache.lastTs === lastTs) return cache.value;
  const value = buildMentionHistory(db);
  cache = { lastTs, value };
  return value;
}
