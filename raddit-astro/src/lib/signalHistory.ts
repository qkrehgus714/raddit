/**
 * 최근 7일 신호 기록 (F2). 신호 이벤트(signal_event)는 재배포해도 남게 저장되지만 화면엔 48시간분만
 * 실렸고 지난 신호를 되짚을 길이 없었다. 사실만 싣는다: 언제·어느 종목이·어떤 등급으로 떴고, 그때 가격과
 * 이력 DB 에 저장된 최근 가격, 그 사이 변화율. 평가하는 말(수익·적중)은 화면에서도 쓰지 않는다.
 * 외부 호출 없음 — 이벤트 표와 quote_snap 만 읽는다.
 */
import type { DatabaseSync } from "node:sqlite";
import type { SignalEvent } from "./signals";

export const SIGNAL_HISTORY = { DAYS: 7, LIMIT: 300 } as const;

export interface SignalHistoryRow extends Pick<SignalEvent,
  "ticker" | "kind" | "stage" | "level" | "detected_at" | "mentions" | "baseline" | "ratio" | "price" | "market_state"> {
  /** 이력 DB 에 저장된 그 종목의 최근 가격 (정시 수집) */
  last_price: number | null;
  last_price_at: number | null;
  /** price → last_price 변화율(%) */
  change_pct: number | null;
}

/** priceDb: 최근 가격을 읽을 이력 DB — 운영은 dev 이력 DB 를 읽기 전용으로 연다(historyDb). 없으면 db */
export function signalHistory(
  db: DatabaseSync | null, nowSec: number, opts: { days?: number; priceDb?: DatabaseSync | null } = {},
): { days: number; items: SignalHistoryRow[] } {
  const days = opts.days ?? SIGNAL_HISTORY.DAYS;
  if (!db) return { days, items: [] };
  const pdb = opts.priceDb ?? db;
  const evs = db.prepare(
    `SELECT ticker, kind, stage, level, detected_at, mentions, baseline, ratio, price, market_state
     FROM signal_event WHERE detected_at >= ? AND kind IN ('surge', 'stage_change')
     ORDER BY detected_at DESC, id DESC LIMIT ?`,
  ).all(nowSec - days * 86_400, SIGNAL_HISTORY.LIMIT) as unknown as SignalHistoryRow[];
  const lastStmt = pdb.prepare("SELECT price, ts FROM quote_snap WHERE ticker = ? AND ts <= ? AND price IS NOT NULL ORDER BY ts DESC LIMIT 1");
  const lastOf = new Map<string, { price: number; ts: number } | null>();
  const items = evs.map(e => {
    if (!lastOf.has(e.ticker)) {
      const r = lastStmt.get(e.ticker, nowSec) as { price: number; ts: number } | undefined;
      lastOf.set(e.ticker, r ? { price: Number(r.price), ts: Number(r.ts) } : null);
    }
    const last = lastOf.get(e.ticker)!;
    const change = last && e.price ? (last.price / e.price - 1) * 100 : null;
    return { ...e, last_price: last?.price ?? null, last_price_at: last?.ts ?? null, change_pct: change == null ? null : Math.round(change * 10) / 10 };
  });
  return { days, items };
}
