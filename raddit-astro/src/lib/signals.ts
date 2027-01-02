/**
 * 레딧 언급 급증 신호 (#128) — 설계 `docs/superpowers/specs/2026-12-03-mention-surge-design.md`.
 *
 * 종목별 평소 언급량(기준선) 대비 현재 24h 언급의 배수로 급증을 재고, 가격 축과 겹쳐
 * 조기·진행·언급↑가격↓ 단계로 나눈다. 가격만 오르고 레딧과 무관한 움직임은 따로 둔다.
 *
 * 이 신호는 "관심이 어디로 옮겨가는가"를 보여 주는 도구이지 매수 신호가 아니다 —
 * 8~10월 백테스트에서 '조기' 뒤 24h 수익률 중앙값은 0.0% 였다(설계 §2.5).
 *
 * 판정은 전부 순수 함수다(입출력만으로 테스트). 아래쪽의 폴러·저장만 부수효과가 있다.
 */

import { decodeEntities, type PriceSession } from "./format";
import type { DatabaseSync } from "node:sqlite";
import { getDb, openReadOnly } from "./db";
import * as up from "./upstream";
import type { MentionItem, SpikeQuote } from "./upstream";
import { checkNews, etDay, isMarketWindow, marketSession, SPIKE } from "./spike";
import type { MarketSession } from "./spike";
import { APEWISDOM_OK, resolveMentions, tradestieBaseline, type MentionSourceInfo } from "./mentionSource";
import { getDaily, peekFinraShortMap } from "./services";
import { WORD_TICKERS } from "./wordTickers";
import { marketFactor } from "./marketFactor";
import { kstTime } from "./tz";
import type { RelatedState } from "./relatedNews";
import { peekRelated, refreshRelated } from "./relatedStore";
import { boardSurges } from "./surgeBoard";

// ── 튜닝 상수 — 임계값 조정은 여기서만 (설계 §4·§5, 결정 D1~D10) ──

export const SIGNAL = {
  K: 2,                         // 평활 상수 — B=0, M=3 이 ×∞ 가 되지 않게
  LEVELS: {
    strong: { minM: 20, minDelta: 10, minRatio: 5 },
    surge:  { minM: 10, minDelta: 8,  minRatio: 3 },  // D1·D2
    watch:  { minM: 5,  minDelta: 4,  minRatio: 3 },
  },
  HOLD_RATIO: 2,                // 이탈 히스테리시스: ratio 가 이 아래로 떨어지면 끈다
  HOLD_M_FRAC: 0.7,             // 또는 M 이 하한의 70% 아래로 내려가면 끈다
  BASELINE_DAYS: 7,             // D3
  MIN_BASELINE_SNAPS: 48,       // 7d 모드로 넘어가는 시간 스냅샷 수 (2일분)
  BASELINE_TTL_MS: 600_000,     // 기준선 SQL 결과 캐시
  STAGE_P1: 5,                  // D4: p1 ≥ 5 → 진행, p1 ≤ −5 → 언급↑가격↓
  STAGE_P5: 20,                 // D4: p5 ≥ 20 → 진행
  UNRELATED_P1: 10,             // D9: 가격 급등 = p1 ≥ 10 OR p5 ≥ 25
  UNRELATED_P5: 25,
  MIN_AVG_VOL: 50_000,          // 가격 급등 소형주 노이즈 컷 (10일 평균 주식수)
  ACCEL_MIN: 5,                 // "가속 중" 배지: accel_1h ≥ max(5, M/6)
  ACCEL_FRAC: 1 / 6,
  POLL_MS: 90_000,
  IDLE_POLL_MS: 600_000,        // 장외 시간(ET 20:00~4:00·주말)은 10분 간격
  /** 장외 시간에 지도 실시간 점만 새로 고치는 간격 — 언급만 받고 시세·판정 상태는 건드리지 않는다 */
  LIVE_IDLE_MS: 120_000,
  RING_KEEP_SEC: 2 * 3600,      // 가속 계산용 언급 링버퍼 (최근 2시간)
  EVENT_KEEP_SEC: 48 * 3600,    // 응답에 싣는 이벤트 이력
  NEWS_FRESH_SEC: 12 * 3600,
  /** 단어형 티커 (D6: 제외가 아니라 꼬리표 + 강 등급 금지). 화면 꼬리표와 같은 목록 — wordTickers.ts (B3) */
  WORD_TICKERS,
  /**
   * 신호에서 아예 빼는 티커 (S4). 언급이 거의 전부 종목이 아닌 다른 뜻으로 확인된 것만 넣는다 —
   * 꼬리표(WORD_TICKERS)로는 '급증' 등급이 그대로 떠서 상위를 차지했다.
   * 근거: 2026-12-07 Arctic Shift 댓글 표본(wallstreetbets·pennystocks 최근 4일, 대문자 토큰 일치분)
   *   AG  29/29 Attorney General(엔비디아·젠슨 황 수사 화제)   PB  20/20 PB&J(땅콩버터)
   *   SF   9/9  SF-86 서식·San Francisco                    GLP 18/18 GLP-1(비만약)
   *   ATS  7/7  대체거래시스템(야간 거래 화제)
   * 실제 종목 이야기가 늘면 다시 표본을 보고 빼야 한다. 전체 언급 목록(/api/data)에는 남는다.
   */
  NOISE_TICKERS: new Set(["AG", "PB", "SF", "GLP", "ATS"]),
} as const;

export type Level = "strong" | "surge" | "watch";
export type Stage = "early" | "active" | "down";
export type BaselineSrc = "7d" | "24h";

export interface SurgeVerdict { level: Level; ratio: number; delta: number; }

/**
 * 급증 판정. ratio = (M+K)/(B+K), delta = M−B. 등급은 강 → 급증 → 관찰 순으로 첫 통과.
 * 단어 티커는 강 등급을 주지 않고 급증으로 내린다 (D6).
 */
export function judgeSurge(M: number, B: number, opts?: { wordTicker?: boolean }): SurgeVerdict | null {
  const ratio = (M + SIGNAL.K) / (B + SIGNAL.K);
  const delta = M - B;
  for (const level of ["strong", "surge", "watch"] as const) {
    const t = SIGNAL.LEVELS[level];
    if (M >= t.minM && delta >= t.minDelta && ratio >= t.minRatio) {
      const lv: Level = level === "strong" && opts?.wordTicker ? "surge" : level;
      return { level: lv, ratio, delta };
    }
  }
  return null;
}

/**
 * 이탈 히스테리시스 — 경계에서 켜졌다 꺼졌다 하지 않게. 새 판정이 있으면 그것을 쓰고,
 * 없으면 이전 등급을 ratio ≥ 2 이고 M ≥ 이전 하한×0.7 인 동안만 유지한다.
 */
export function holdLevel(prev: Level | null, now: SurgeVerdict | null, M: number, B: number): Level | null {
  if (now) return now.level;
  if (!prev) return null;
  const ratio = (M + SIGNAL.K) / (B + SIGNAL.K);
  return ratio >= SIGNAL.HOLD_RATIO && M >= SIGNAL.LEVELS[prev].minM * SIGNAL.HOLD_M_FRAC ? prev : null;
}

export interface BaselineTable {
  snapCount: number;              // 창 안의 서로 다른 시간 스냅샷 수
  /** 실제로 쌓인 기준선 일수 (스냅샷 수 / 24, 소수 1자리). 창이 꽉 차도 6일 — 최근 24시간은 빠진다. */
  days?: number;
  byTicker: Map<string, number>;  // 평균 언급 (목록에 없던 시각은 0)
}

/** 시간 스냅샷 수 → 일수 (소수 1자리). 화면 라벨 "최근 N일 평균"에 그대로 쓴다. */
export function baselineDays(snapCount: number): number {
  return Math.round((snapCount / 24) * 10) / 10;
}

/** 기준선 창 [now−7d, now−24h). 끝을 열어 두는 이유: 현재 24h 창과 겹치면 급증이 기준선에 섞인다. */
export function baselineWindow(nowSec: number): [number, number] {
  return [nowSec - SIGNAL.BASELINE_DAYS * 86_400, nowSec - 86_400];
}

/** mention_snap 행 → 7일 기준선. DB 경로는 같은 계산을 SQL 로 한다 (loadBaseline). */
export function computeBaseline(
  rows: Array<{ ts: number; ticker: string; mentions: number }>, nowSec: number,
): BaselineTable {
  const [from, to] = baselineWindow(nowSec);
  const stamps = new Set<number>();
  const sums = new Map<string, number>();
  for (const r of rows) {
    if (r.ts < from || r.ts >= to) continue;
    stamps.add(r.ts);
    sums.set(r.ticker, (sums.get(r.ticker) ?? 0) + r.mentions);
  }
  const n = stamps.size;
  const byTicker = new Map<string, number>();
  if (n) for (const [t, s] of sums) byTicker.set(t, s / n);
  return { snapCount: n, days: baselineDays(n), byTicker };
}

/**
 * 종목 하나의 기준선. 창 안 스냅샷이 48개 이상이면 7d, 아니면 임시로 mentions_24h_ago.
 * null 은 0 으로 본다 — 대부분 "하루 전에는 목록에 없었음"이다(설계 §2.2, 85%).
 */
export function pickBaseline(
  table: BaselineTable | null, ticker: string, mentions24hAgo: number | null | undefined,
): { value: number; src: BaselineSrc } {
  if (table && table.snapCount >= SIGNAL.MIN_BASELINE_SNAPS) {
    return { value: table.byTicker.get(ticker) ?? 0, src: "7d" };
  }
  return { value: mentions24hAgo ?? 0, src: "24h" };
}

/**
 * 시장 보정 평소 (B2) — 평소 × 그 시각 시장 배수(전체 종목 배수의 중앙값, marketFactor.ts).
 * 이렇게 두면 배수·차이·히스테리시스·지도·상세가 모두 "시장 대비"로 맞는다.
 */
export function adjustedBaseline(
  table: BaselineTable | null, ticker: string, mentions24hAgo: number | null | undefined, factor: number,
): { value: number; src: BaselineSrc } {
  const b = pickBaseline(table, ticker, mentions24hAgo);
  return { value: b.value * factor, src: b.src };
}

/** 이번 회차 언급 목록의 시장 배수 */
export function liveMarketFactor(mentions: MentionItem[], table: BaselineTable | null): number {
  return marketFactor(mentions.filter(it => !SIGNAL.NOISE_TICKERS.has(it.ticker))
    .map(it => [it.mentions, pickBaseline(table, it.ticker, it.mentions_24h_ago).value] as const), SIGNAL.K);
}

/**
 * 단계 (D4·D5·D7). 가격을 모르면(p1·p5 null) 조기로 본다 — 언급 급증 자체는 사실이다.
 * ETF 는 거시 반응이 대부분이라 '조기'에서 뺀다(null). 진행·하락은 남긴다.
 */
export function classifyStage(
  level: Level | null, p1: number | null, p5: number | null, opts?: { etf?: boolean },
): Stage | null {
  if (!level) return null;
  let stage: Stage;
  if (p1 != null && p1 <= -SIGNAL.STAGE_P1) stage = "down";
  else if ((p1 != null && p1 >= SIGNAL.STAGE_P1) || (p5 != null && p5 >= SIGNAL.STAGE_P5)) stage = "active";
  else stage = "early";
  if (stage === "early" && opts?.etf) return null;
  return stage;
}

/** 레딧 무관 판정용 가격 급등 (D9). 평균 거래량 50k 미만은 노이즈로 본다. */
export function isPriceSpike(p1: number | null, p5: number | null, avgVol: number | null): boolean {
  if (avgVol == null || avgVol < SIGNAL.MIN_AVG_VOL) return false;
  return (p1 != null && p1 >= SIGNAL.UNRELATED_P1) || (p5 != null && p5 >= SIGNAL.UNRELATED_P5);
}

/**
 * 당일 변화율 — **언제나 "오늘 정규장 개장 전 마지막 종가" 대비**로 고정한다(A-6 기준점 혼용 방지).
 * - 정규장: regularMarketChangePercent
 * - 프리마켓: 장외가 / regularMarketPrice − 1 (프리마켓의 regularMarketPrice 가 전일 종가)
 * - 애프터·마감 후: (1 + 정규장 등락) × 장외가 / 오늘 종가 − 1. 장외가 / 오늘 종가 만 쓰면
 *   낮에 +8% 오른 종목이 저녁에 p1≈0 이 되어 '조기'로 돌아간다(실측 12-03 ET 20:36).
 * - 야간(OVERNIGHT, 23/5): 같은 ET 날짜 저녁이면 애프터와 같고, 자정을 넘었거나 일요일 밤이면
 *   프리와 같다. 야간 가격은 야후 기준 Blue Ocean ATS 체결가이며 참고용이다.
 */
export function p1FromQuote(
  q: Pick<SpikeQuote, "price" | "ext_price" | "day_change_pct" | "market_state"> & { regular_time?: number | null },
  nowSec: number = Date.now() / 1000,
): number | null {
  if (q.market_state !== "REGULAR" && q.ext_price != null && q.price) {
    if (q.market_state === "PRE") return (q.ext_price / q.price - 1) * 100;
    // 야간: 정규장이 끝난 그 ET 날짜 저녁이면 애프터처럼 누적, 자정을 넘었거나(다음 거래일)
    // 주말을 건넜으면(일요일 밤) 프리처럼 직전 종가 대비.
    if (q.market_state === "OVERNIGHT"
      && (q.regular_time == null || etDay(q.regular_time) !== etDay(nowSec))) {
      return (q.ext_price / q.price - 1) * 100;
    }
    if (q.day_change_pct == null) return null;
    return ((1 + q.day_change_pct / 100) * (q.ext_price / q.price) - 1) * 100;
  }
  return q.day_change_pct ?? null;
}

/** 야간 세션 체결가가 있는 시세인지. 없으면 p1 은 직전 정규장 등락 그대로다(야간 거래 없음). */
export function hasOvernightPrice(q: Pick<SpikeQuote, "ext_price" | "market_state">): boolean {
  return q.market_state === "OVERNIGHT" && q.ext_price != null;
}

/**
 * 표시 가격과 그 세션. 장외 체결가가 있으면 그것을 보이되 어떤 세션 가격인지 함께 낸다 —
 * 신호 행($89.10 야간)과 상세 차트($96.12 정규장)가 말없이 달라 보이던 문제 (#174).
 */
export function priceOf(q: Pick<SpikeQuote, "price" | "ext_price" | "market_state">): {
  price: number | null; price_session: PriceSession | null; regular_price: number | null;
} {
  const regular = q.price ?? null;
  if (q.ext_price != null && q.market_state && q.market_state !== "REGULAR") {
    const session: PriceSession = q.market_state === "PRE" ? "pre" : q.market_state === "OVERNIGHT" ? "overnight" : "post";
    return { price: q.ext_price, price_session: session, regular_price: regular };
  }
  return { price: regular, price_session: regular == null ? null : "regular", regular_price: regular };
}

/** 5거래일 변화율 — 오늘(ET) 봉은 빼고, 마지막 완료 종가 / 그 5거래일 전 종가 − 1. */
export function p5FromDaily(points: Array<{ t: number; c: number | null }>, todayEt: string): number | null {
  const closes = points.filter(p => p.c != null && etDay(p.t) !== todayEt).map(p => p.c as number);
  if (closes.length < 6) return null;
  const last = closes[closes.length - 1];
  const prev = closes[closes.length - 6];
  return prev ? (last / prev - 1) * 100 : null;
}

/**
 * "직전 1시간 언급 수" 근사 (설계 §4.4, 정확도 미검증). 24h 창에서 한 시간이 빠지고
 * 한 시간이 들어왔다고 보고, 빠진 한 시간을 평균치로 가정했다. 판정에는 쓰지 않는다.
 */
export function accel1h(M: number, M1h: number | null): number | null {
  return M1h == null ? null : M - M1h + M1h / 24;
}

export type Flag = "etf" | "word_ticker" | "accelerating";

export function tickerFlags(
  ticker: string, o: { quoteType: string | null; mentions: number; accel: number | null },
): Flag[] {
  const flags: Flag[] = [];
  if (o.quoteType === "ETF") flags.push("etf");
  if (SIGNAL.WORD_TICKERS.has(ticker)) flags.push("word_ticker");
  if (o.accel != null && o.accel >= Math.max(SIGNAL.ACCEL_MIN, o.mentions * SIGNAL.ACCEL_FRAC)) {
    flags.push("accelerating");
  }
  return flags;
}

// ── 응답 형식 (설계 §8.1) ──

export interface SignalItem {
  ticker: string;
  name: string | null;
  stage: Stage;
  level: Level;
  mentions: number;
  baseline: number;
  baseline_src: BaselineSrc;
  ratio: number;
  delta: number;
  accel_1h: number | null;
  rank: number;
  rank_24h_ago: number | null;
  /** 표시 가격 — 장외면 장외가. 어떤 가격인지는 price_session 이 밝힌다 */
  price: number | null;
  price_session: PriceSession | null;
  /** 직전 정규장 가격 (상세 차트의 현재가와 같은 값) */
  regular_price: number | null;
  p1: number | null;
  p5: number | null;
  market_state: string | null;
  p1_overnight: boolean;          // p1 에 야간 체결가가 들어갔는지 (참고용 표시)
  flags: Flag[];
  first_seen: number | null;      // 최근 24h 안 첫 이벤트 (epoch sec)
  stage_since: number | null;     // 현재 단계 이벤트 시각
  prev_stage: Stage | null;       // 직전 단계 (전이 표시용)
  news: "none" | "recent" | "unknown" | null;
  news_title: string | null;
  news_url: string | null;
  short_vol_pct?: number | null;
  /** 첫 화면 급증 칸의 관련 소식 (relatedStore.ts). 급증·강 상위 몇 종목만 있다 */
  related?: RelatedState;
}

export interface UnrelatedItem {
  ticker: string;
  name: string | null;
  price: number | null;
  price_session: PriceSession | null;
  regular_price: number | null;
  p1: number | null;
  p5: number | null;
  mentions: number;
  market_state: string | null;
  p1_overnight: boolean;
  source: "watch" | "screener";
  short_vol_pct?: number | null;
}

export interface SignalEvent {
  id: number;
  ticker: string;
  kind: "surge" | "stage_change" | "price_only";
  stage: Stage | "unrelated";
  level: Level | null;
  detected_at: number;
  mentions: number | null;
  baseline: number | null;
  baseline_src: BaselineSrc | null;
  ratio: number | null;
  price: number | null;
  p1: number | null;
  p5: number | null;
  market_state: string | null;
  news: string | null;
  news_title: string | null;
  news_url: string | null;
}

export interface SignalsPayload {
  generated_at: string;           // KST HH:MM:SS
  market_open: boolean;
  /** ET 벽시계 기준 현재 세션 (23/5). 야간 가격은 참고용이라 화면에 구분해 보여 준다. */
  session: MarketSession;
  /** days: 기준선에 실제로 쌓인 일수 — 라벨은 "7일"이 아니라 이 값으로 쓴다(최대 6, 최근 24시간 제외). */
  baseline: {
    mode: "7d" | "24h" | "mixed"; snap_count: number; days: number; coverage_7d: number;
    /** 시장 배수 (B2) — 평소에 곱한 값. 1 이면 보정 없음 */
    market_factor: number;
  };
  /** 언급 수의 출처. apewisdom 이 아니면 baseline·ratio 도 그 출처의 지난 날들로 낸 값이다 */
  source: MentionSourceInfo;
  persisted: boolean;             // signal_event 를 저장할 수 있는지 (DB 유무)
  items: SignalItem[];
  unrelated: UnrelatedItem[];
  events: SignalEvent[];
}

// ── 레딧 밖 급등 (P5, 설계 §5.3) ──

export interface PoolRow {
  ticker: string;
  quote: SpikeQuote;
  p5: number | null;
  source: "watch" | "screener";
}

/**
 * 가격 급등 모집단 → 레딧 무관 목록. 조건: 가격 급등(D9: p1 ≥ 10 OR p5 ≥ 25, 평균 거래량 ≥ 50k)
 * AND 언급 급증 등급이 없음(관찰 포함) AND 신호 목록에 없음. p1 내림차순.
 *
 * 설계 §5.2 의 "(M < 5 OR ratio < 1.5)" 대신 "등급 없음"을 쓴다 — 그대로 쓰면 §9 표의
 * QBTS(M=5, ×2.3)가 어느 목록에도 들지 않는다. 이렇게 하면 네 단계가 겹치지 않게 나뉜다.
 */
export function pickUnrelated(
  rows: PoolRow[],
  ctx: {
    mentions: Map<string, number>;
    baseline: (ticker: string) => { value: number; src: BaselineSrc };
    signalTickers: Set<string>;
    nowSec?: number;
  },
): UnrelatedItem[] {
  const best = new Map<string, UnrelatedItem>();
  for (const r of rows) {
    if (ctx.signalTickers.has(r.ticker)) continue;
    const p1 = p1FromQuote(r.quote, ctx.nowSec);
    if (!isPriceSpike(p1, r.p5, r.quote.avg_vol_10d)) continue;
    const M = ctx.mentions.get(r.ticker) ?? 0;
    if (judgeSurge(M, ctx.baseline(r.ticker).value)) continue;
    const prev = best.get(r.ticker);
    if (prev && prev.source === "screener") continue;
    best.set(r.ticker, {
      ticker: r.ticker, name: r.quote.name, ...priceOf(r.quote),
      p1: p1 == null ? null : round2(p1), p5: r.p5 == null ? null : round2(r.p5),
      mentions: M, market_state: r.quote.market_state, p1_overnight: hasOvernightPrice(r.quote), source: r.source,
    });
  }
  return [...best.values()].sort((a, b) => (b.p1 ?? -Infinity) - (a.p1 ?? -Infinity));
}

export const SCREENER = {
  IDS: ["day_gainers", "small_cap_gainers"],
  COUNT: 50,
  TTL_MS: 15 * 60_000,          // D10: 15분마다 1회
  MAX_ITEMS: 40,
} as const;

let poolCache: { at: number; rows: PoolRow[] } | null = null;

/**
 * 야간 세션이면 스크리너 출처 종목의 시세를 v7 quote(overnightPrice=true)로 다시 받아 바꾼다 (N4).
 * 스크리너는 overnightPrice 를 받지 않아 야간에 PREPRE + **지난 거래일 등락**을 준다 — 그대로 두면
 * 일요일 밤 '레딧 밖 급등'이 금요일 급등주로 채워진다(12-07 실측 28건). 다시 받지 못한 종목은
 * 지난 거래일 값을 보여 주지 않도록 뺀다. 출처(source)는 그대로 둔다.
 */
export async function refreshScreenerForSession(
  pool: Map<string, { q: SpikeQuote; source: PoolRow["source"] }>,
  session: MarketSession,
  fetchQuotes: (tickers: string[]) => Promise<Map<string, SpikeQuote>>,
): Promise<void> {
  if (session !== "overnight") return;
  const tickers = [...pool].filter(([, v]) => v.source === "screener").map(([t]) => t);
  if (!tickers.length) return;
  let fresh = new Map<string, SpikeQuote>();
  try { fresh = await fetchQuotes(tickers); } catch { /* 실패 = 전부 뺀다 */ }
  for (const t of tickers) {
    const q = fresh.get(t);
    if (q) pool.set(t, { q, source: "screener" });
    else pool.delete(t);
  }
}

/**
 * 실제 공급원: 모집단 = 스크리너 상위 ∪ 언급 상위 120.
 * 모집단 시세·5일 종가는 15분 캐시한다. 신호 목록·기준선 필터는 매 회차 다시 적용한다.
 */
async function realUnrelatedSource(ctx: UnrelatedCtx): Promise<UnrelatedItem[]> {
  const nowMs = ctx.nowSec * 1000;
  if (!poolCache || nowMs - poolCache.at >= SCREENER.TTL_MS) {
    const quotes = new Map<string, { q: SpikeQuote; source: PoolRow["source"] }>();
    for (const id of SCREENER.IDS) {
      try {
        for (const [t, q] of await up.fetchScreener(id, SCREENER.COUNT)) quotes.set(t, { q, source: "screener" });
      } catch (e) {
        console.warn(`[signals] 스크리너 ${id} 실패:`, e instanceof Error ? e.message : e);
      }
    }
    await refreshScreenerForSession(quotes, marketSession(new Date(nowMs)), up.fetchSpikeQuotes);
    const today = etDay(ctx.nowSec);
    const watch = new Set<string>([
      ...[...ctx.mentions.values()].sort((a, b) => b.mentions - a.mentions).slice(0, SPIKE.WATCH_MAX).map(m => m.ticker),
    ]);
    const need = [...watch].filter(t => !quotes.has(t));
    if (need.length) {
      for (const [t, q] of await up.fetchSpikeQuotes(need)) quotes.set(t, { q, source: "watch" });
    }
    const closes = await up.fetchDailyClosesBatch([...quotes.keys()]);
    poolCache = {
      at: nowMs,
      rows: [...quotes].map(([ticker, { q, source }]) => ({
        ticker, quote: q, source, p5: p5FromDaily(closes.get(ticker) ?? [], today),
      })),
    };
  }
  return pickUnrelated(poolCache.rows, {
    mentions: new Map([...ctx.mentions].map(([t, m]) => [t, m.mentions])),
    baseline: (t) => adjustedBaseline(ctx.table, t, ctx.mentions.get(t)?.mentions_24h_ago, ctx.factor ?? 1),
    signalTickers: ctx.signalTickers,
    nowSec: ctx.nowSec,
  }).slice(0, SCREENER.MAX_ITEMS);
}

// ── 저장 (signal_event) ──

/** 이벤트 기록. 같은 종목·단계·UTC 날짜는 한 번만 (UNIQUE 로 막는다). 새로 쓰였으면 true. */
export function saveEvent(db: DatabaseSync, e: Omit<SignalEvent, "id">): boolean {
  const r = db.prepare(
    `INSERT OR IGNORE INTO signal_event
     (ticker, kind, stage, level, detected_at, mentions, baseline, baseline_src, ratio,
      price, p1, p5, market_state, news, news_title, news_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(e.ticker, e.kind, e.stage, e.level, e.detected_at, e.mentions, e.baseline, e.baseline_src,
    e.ratio, e.price, e.p1, e.p5, e.market_state, e.news, e.news_title, e.news_url);
  return Number(r.changes) > 0;
}

export function recentEvents(db: DatabaseSync, nowSec: number, keepSec: number = SIGNAL.EVENT_KEEP_SEC): SignalEvent[] {
  return db.prepare(
    "SELECT * FROM signal_event WHERE detected_at >= ? ORDER BY detected_at DESC, id DESC LIMIT 500",
  ).all(nowSec - keepSec) as unknown as SignalEvent[];
}

/** 7일 기준선 SQL — computeBaseline 과 같은 계산. 인덱스 (ticker, ts) 대신 ts 범위로 훑는다. */
export function loadBaseline(db: DatabaseSync, nowSec: number): BaselineTable {
  const [from, to] = baselineWindow(nowSec);
  const n = Number((db.prepare(
    "SELECT COUNT(DISTINCT ts) AS n FROM mention_snap WHERE ts >= ? AND ts < ?",
  ).get(from, to) as { n: number }).n);
  const byTicker = new Map<string, number>();
  if (n) {
    const rows = db.prepare(
      "SELECT ticker, SUM(mentions) AS s FROM mention_snap WHERE ts >= ? AND ts < ? GROUP BY ticker",
    ).all(from, to) as unknown as Array<{ ticker: string; s: number }>;
    for (const r of rows) byTicker.set(r.ticker, Number(r.s) / n);
  }
  return { snapCount: n, days: baselineDays(n), byTicker };
}

// ── 폴러 상태 (인메모리) ──

interface TickerState { level: Level; stage: Stage; }
const states = new Map<string, TickerState>();
/** 가속 계산용 — 폴링마다 언급 스냅샷을 쌓는다 (ts, ticker→M) */
const ring: Array<{ t: number; m: Map<string, number> }> = [];
let baselineCache: { at: number; table: BaselineTable | null } | null = null;
let latest: SignalsPayload | null = null;
let latestAt = 0;

/**
 * 언급 지도 실시간 점 — 폴러가 계산할 때 같이 남기는 [언급, 평소, 레딧 순위, 등급].
 * 조회는 이 값만 읽는다(요청이 외부 호출을 일으키지 않게). 언급 3 이상·신호 종목만, 상한 LIVE_MAX.
 */
export interface MentionLive {
  /** 마지막 계산 시각(초) */
  ts: number;
  /** 언급 값이 실제로 바뀐 마지막 계산 시각(초) — ApeWisdom 갱신 주기를 화면에 보이려고 */
  changed_at: number;
  m: Record<string, [number, number, number | null, string]>;
}
const LIVE_MAX = 400;
let liveRows = new Map<string, [number, number, number | null, string]>();
let liveTs = 0, liveChangedAt = 0, liveSig = "";
const LV_CHAR: Record<Level, string> = { strong: "s", surge: "u", watch: "w" };

function setLive(
  mentions: MentionItem[], table: BaselineTable | null, levelOf: (t: string, M: number, B: number) => Level | null, nowSec: number,
  factor: number,
): void {
  const rows = new Map<string, [number, number, number | null, string]>();
  mentions.forEach((it, i) => {
    if (rows.size >= LIVE_MAX || SIGNAL.NOISE_TICKERS.has(it.ticker)) return;
    const b = adjustedBaseline(table, it.ticker, it.mentions_24h_ago, factor).value;
    const lv = levelOf(it.ticker, it.mentions, b);
    if (it.mentions < 3 && !lv) return;
    rows.set(it.ticker, [it.mentions, Math.round(b * 10) / 10, i + 1, lv ? LV_CHAR[lv] : "-"]);
  });
  const sig = [...rows].map(([t, r]) => `${t}:${r[0]}`).join(",");
  if (sig !== liveSig) { liveSig = sig; liveChangedAt = nowSec; }
  liveRows = rows; liveTs = nowSec;
}

/**
 * 장외 시간용 — 언급만 다시 받아 실시간 점을 갱신한다. 시세 조회·판정 상태(states)·신호 결과(latest)는
 * 건드리지 않는다. 등급은 직전 판정 상태를 이전 등급으로 삼아 같은 규칙(judgeSurge·holdLevel)으로 본다.
 */
export async function refreshLive(deps: SignalDeps = depsOverride ?? REAL, nowMs: number = Date.now()): Promise<void> {
  if (stateSource !== "apewisdom") return; // 지도 이력은 ApeWisdom 값이라 다른 출처 점을 얹지 않는다
  const mentions = dedupe(await deps.fetchMentions());
  const table = deps.baseline(nowMs);
  setLive(mentions, table, (t, M, B) => holdLevel(states.get(t)?.level ?? null,
    judgeSurge(M, B, { wordTicker: SIGNAL.WORD_TICKERS.has(t) }), M, B), Math.floor(nowMs / 1000),
    liveMarketFactor(mentions, table));
}

/** 요청한 종목 + 지금 신호·관찰인 종목. 계산 전이면 빈 결과. */
export function getMentionLive(tickers: Iterable<string>): MentionLive {
  const m: MentionLive["m"] = {};
  for (const t of tickers) { const r = liveRows.get(t); if (r) m[t] = r; }
  for (const [t, r] of liveRows) if (r[3] !== "-") m[t] = r;
  return { ts: liveTs, changed_at: liveChangedAt, m };
}
/** 응답이 이보다 오래 묵었으면 요청 때 다시 계산한다 (폴러가 꺼졌거나 밀렸을 때). */
const MAX_AGE_MS = 120_000;
/** 레딧 밖 급등 후보 공급원. 테스트는 null 이나 가짜로 갈아끼운다. */
let unrelatedSource: ((ctx: UnrelatedCtx) => Promise<UnrelatedItem[]>) | null = (ctx) => realUnrelatedSource(ctx);

export interface UnrelatedCtx {
  nowSec: number;
  /** 이번 회차에 언급 목록에 있던 종목 (ticker → 언급 항목) */
  mentions: Map<string, MentionItem>;
  /** 이번 회차 신호 목록에 든 종목 — 레딧 무관에서 뺀다 */
  signalTickers: Set<string>;
  table: BaselineTable | null;
  /** 시장 배수 (B2) — 없으면 1 */
  factor?: number;
}

export function setUnrelatedSource(fn: typeof unrelatedSource): void {
  unrelatedSource = fn;
}

/** 테스트 전용 */
export function _resetSignalState(): void {
  resetSourceState();
  stateSource = "apewisdom";
  baselineCache = null;
  latest = null;
  latestAt = 0;
  poolCache = null;
}

/** 앞 회차에 기대는 상태(이전 등급·한 시간 전 언급·실시간 점)의 출처. 바뀌면 전부 버린다 — 단위가 달라 이어 쓰면 가짜 급증이 된다 */
let stateSource: MentionSourceInfo["id"] = "apewisdom";
function resetSourceState(): void {
  states.clear();
  ring.length = 0;
  liveRows = new Map(); liveTs = 0; liveChangedAt = 0; liveSig = "";
}

let depsOverride: SignalDeps | null = null;
/** 테스트 전용 — getSignals·폴러가 쓸 업스트림을 바꾼다. null 이면 실제 업스트림. */
export function _setSignalDeps(d: SignalDeps | null): void {
  depsOverride = d;
}

function ringM1h(ticker: string, nowSec: number): number | null {
  // 한 시간 전 ±10분 안에서 가장 가까운 스냅샷
  let best: { d: number; v: number } | null = null;
  for (const s of ring) {
    const d = Math.abs(s.t - (nowSec - 3600));
    if (d > 600) continue;
    const v = s.m.get(ticker);
    if (v == null) continue;
    if (!best || d < best.d) best = { d, v };
  }
  return best?.v ?? null;
}

/** 기준선 원천 — RADDIT_HISTORY_DB_PATH(읽기 전용, D11: dev 가 prod 이력을 읽을 때) 또는 자기 DB. */
export function historyDb(): DatabaseSync | null {
  const path = process.env.RADDIT_HISTORY_DB_PATH?.trim();
  return path ? openReadOnly(path) : getDb();
}

function baselineTable(nowMs: number): BaselineTable | null {
  if (baselineCache && nowMs - baselineCache.at < SIGNAL.BASELINE_TTL_MS) return baselineCache.table;
  let table: BaselineTable | null = null;
  try {
    const db = historyDb();
    if (db) table = loadBaseline(db, Math.floor(nowMs / 1000));
  } catch (e) {
    console.warn("[signals] 기준선 조회 실패 — 임시 기준선으로:", e instanceof Error ? e.message : e);
  }
  baselineCache = { at: nowMs, table };
  return table;
}

/** 업스트림 주입점 — 테스트가 네트워크 없이 1회 계산을 검증할 수 있게. */
export interface SignalDeps {
  fetchMentions: () => Promise<MentionItem[]>;
  fetchQuotes: (tickers: string[]) => Promise<Map<string, SpikeQuote>>;
  fetchDaily: (ticker: string) => Promise<Array<{ t: number; c: number | null }>>;
  checkNews: (ticker: string) => Promise<{ news: "none" | "recent" | "unknown"; news_title: string | null; news_url: string | null }>;
  db: () => DatabaseSync | null;
  baseline: (nowMs: number) => BaselineTable | null;
}

const REAL: SignalDeps = {
  fetchMentions: () => up.fetchMentions("all-stocks"),
  fetchQuotes: (tickers) => up.fetchSpikeQuotes(tickers),
  fetchDaily: async (ticker) => (await getDaily(ticker)).points ?? [],
  checkNews: (ticker) => checkNews(ticker, SIGNAL.NEWS_FRESH_SEC),
  db: () => getDb(),
  baseline: baselineTable,
};

function kstNow(nowMs: number): string {
  return kstTime(new Date(nowMs));
}

/** 같은 ApeWisdom 티커가 페이지 간 중복으로 올 수 있다 — 먼저 나온(언급 많은) 쪽을 남긴다. */
function dedupe(items: MentionItem[]): MentionItem[] {
  const seen = new Set<string>();
  return items.filter(it => (seen.has(it.ticker) ? false : (seen.add(it.ticker), true)));
}

/**
 * 1회 계산: 언급 → 기준선 → 급증 판정 → 후보만 시세·5일 변화 → 단계 → 이벤트 저장 → 응답.
 * 결과는 모듈에 보관하고 /api/signals 가 직렬화만 한다.
 */
export async function computeSignals(
  deps: SignalDeps = REAL, nowMs: number = Date.now(), source: MentionSourceInfo = APEWISDOM_OK,
): Promise<SignalsPayload> {
  const isApe = source.id === "apewisdom";
  const nowSec = Math.floor(nowMs / 1000);
  const mentions = dedupe(await deps.fetchMentions());
  const table = deps.baseline(nowMs);
  // 다른 출처는 '오늘 누적'이라 이른 시간엔 전부 적다. 시장 배수를 곱하면 평소가 낮아져 가짜 급증이 된다
  const factor = isApe ? liveMarketFactor(mentions, table) : 1;
  if (source.id !== stateSource) { resetSourceState(); stateSource = source.id; }

  // 가속 링버퍼
  // 판정 후보가 될 수 있는 종목(M ≥ 3)만 담는다 — 840종목 × 2시간을 다 들고 있을 필요가 없다
  ring.push({ t: nowSec, m: new Map(mentions.filter(m => m.mentions >= 3).map(m => [m.ticker, m.mentions])) });
  while (ring.length && ring[0].t < nowSec - SIGNAL.RING_KEEP_SEC) ring.shift();

  // 1) 급증 판정 — 관찰 하한(M ≥ 5) 미만은 볼 필요가 없다 (히스테리시스 유지 대상은 예외)
  interface Cand { it: MentionItem; rank: number; base: { value: number; src: BaselineSrc }; v: SurgeVerdict | null; level: Level; }
  const cands: Cand[] = [];
  mentions.forEach((it, i) => {
    if (SIGNAL.NOISE_TICKERS.has(it.ticker)) return;
    const prev = states.get(it.ticker)?.level ?? null;
    if (it.mentions < SIGNAL.LEVELS.watch.minM * SIGNAL.HOLD_M_FRAC && !prev) return;
    const base = adjustedBaseline(table, it.ticker, it.mentions_24h_ago, factor);
    const v = judgeSurge(it.mentions, base.value, { wordTicker: SIGNAL.WORD_TICKERS.has(it.ticker) });
    const level = holdLevel(prev, v, it.mentions, base.value);
    if (level) cands.push({ it, rank: i + 1, base, v, level });
  });
  const candTickers = new Set(cands.map(c => c.it.ticker));
  for (const t of [...states.keys()]) if (!candTickers.has(t)) states.delete(t);

  // 지도 실시간 점 (#174 후속) — 판정과 같은 평소·등급을 그대로 남긴다
  const lvOf = new Map(cands.map(c => [c.it.ticker, c.level]));
  if (isApe) setLive(mentions, table, t => lvOf.get(t) ?? null, nowSec, factor);

  // 2) 후보만 시세 (v7 배치) + 5일 변화 (일봉 10분 캐시)
  const quotes = cands.length ? await deps.fetchQuotes([...candTickers]) : new Map<string, SpikeQuote>();
  const todayEt = etDay(nowSec);
  const p5s = new Map<string, number | null>();
  await Promise.all(cands.map(async c => {
    try { p5s.set(c.it.ticker, p5FromDaily(await deps.fetchDaily(c.it.ticker), todayEt)); }
    catch { p5s.set(c.it.ticker, null); }
  }));

  // 3) 단계·이벤트
  // 이벤트 이력에는 출처 칸이 없다 — ApeWisdom 값만 쓴다
  const db = isApe ? deps.db() : null;
  const items: SignalItem[] = [];
  for (const c of cands) {
    const q = quotes.get(c.it.ticker) ?? null;
    const p1 = q ? p1FromQuote(q, nowSec) : null;
    const p5 = p5s.get(c.it.ticker) ?? null;
    const quoteType = q?.quote_type ?? null;
    const stage = classifyStage(c.level, p1, p5, { etf: quoteType === "ETF" });
    if (!stage) { states.delete(c.it.ticker); continue; }
    const prev = states.get(c.it.ticker) ?? null;
    states.set(c.it.ticker, { level: c.level, stage });

    const ratio = (c.it.mentions + SIGNAL.K) / (c.base.value + SIGNAL.K);
    const M1h = ringM1h(c.it.ticker, nowSec);
    const accel = accel1h(c.it.mentions, M1h);
    const item: SignalItem = {
      ticker: c.it.ticker,
      name: q?.name ?? decodeEntities(c.it.name) ?? null,
      stage, level: c.level,
      mentions: c.it.mentions,
      baseline: round2(c.base.value), baseline_src: c.base.src,
      ratio: round2(ratio), delta: round2(c.it.mentions - c.base.value),
      accel_1h: accel == null ? null : round2(accel),
      rank: c.rank, rank_24h_ago: c.it.rank_24h_ago || null,
      ...(q ? priceOf(q) : { price: null, price_session: null, regular_price: null }),
      p1: p1 == null ? null : round2(p1), p5: p5 == null ? null : round2(p5),
      market_state: q?.market_state ?? null,
      p1_overnight: q ? hasOvernightPrice(q) : false,
      flags: tickerFlags(c.it.ticker, { quoteType, mentions: c.it.mentions, accel }),
      first_seen: null, stage_since: null, prev_stage: null,
      news: null, news_title: null, news_url: null,
    };
    items.push(item);

    // 이벤트: 관찰 등급은 기록·알림하지 않는다 (설계 §4.3). 처음 켜졌거나 단계가 바뀌었을 때만.
    if (db && c.level !== "watch" && (!prev || prev.stage !== stage || prev.level === "watch")) {
      try {
        const news = await deps.checkNews(c.it.ticker);
        const wrote = saveEvent(db, {
          ticker: item.ticker, kind: prev && prev.level !== "watch" ? "stage_change" : "surge",
          stage, level: c.level, detected_at: nowSec,
          mentions: item.mentions, baseline: item.baseline, baseline_src: item.baseline_src, ratio: item.ratio,
          price: item.price, p1: item.p1, p5: item.p5, market_state: item.market_state, ...news,
        });
        if (wrote) console.log(`[signals] ${item.ticker} ${c.level}/${stage} M=${item.mentions} ×${item.ratio}`);
      } catch (e) {
        console.warn("[signals] 이벤트 저장 실패:", e instanceof Error ? e.message : e);
      }
    }
  }

  // 4) 레딧 밖 급등 — 신호 목록에 든 종목은 뺀다. 하루 한 번 price_only 이벤트로 남긴다.
  let unrelated: UnrelatedItem[] = [];
  if (unrelatedSource) {
    try {
      unrelated = await unrelatedSource({
        nowSec, table, factor, signalTickers: new Set(items.map(i => i.ticker)),
        mentions: new Map(mentions.map(m => [m.ticker, m])),
      });
    } catch (e) {
      console.warn("[signals] 레딧 밖 급등 조회 실패:", e instanceof Error ? e.message : e);
    }
  }
  if (db) {
    for (const u of unrelated) {
      try {
        saveEvent(db, {
          ticker: u.ticker, kind: "price_only", stage: "unrelated", level: null, detected_at: nowSec,
          mentions: u.mentions, baseline: null, baseline_src: null, ratio: null,
          price: u.price, p1: u.p1, p5: u.p5, market_state: u.market_state,
          news: null, news_title: null, news_url: null,
        });
      } catch { /* 이력 저장 실패는 응답에 영향 없음 */ }
    }
  }

  // 5) 이벤트 이력으로 첫 포착·단계 시작·뉴스를 채운다 (재배포해도 남는다)
  let events: SignalEvent[] = [];
  if (db) {
    try { events = recentEvents(db, nowSec); } catch { events = []; }
  }
  annotate(items, events, nowSec);

  items.sort(compareItems);
  const sevenD = items.filter(i => i.baseline_src === "7d").length;
  const payload: SignalsPayload = {
    generated_at: kstNow(nowMs),
    market_open: isMarketWindow(new Date(nowMs)),
    session: marketSession(new Date(nowMs)),
    baseline: {
      mode: !items.length ? (table && table.snapCount >= SIGNAL.MIN_BASELINE_SNAPS ? "7d" : "24h")
        : sevenD === items.length ? "7d" : sevenD === 0 ? "24h" : "mixed",
      snap_count: table?.snapCount ?? 0,
      days: baselineDays(table?.snapCount ?? 0),
      coverage_7d: items.length ? round2(sevenD / items.length) : 0,
      market_factor: round2(factor),
    },
    source,
    persisted: db != null,
    items, unrelated, events,
  };
  latest = payload;
  latestAt = nowMs;
  return payload;
}

/** 이벤트 이력에서 첫 포착(24h)·현재 단계 시작·직전 단계·뉴스를 채운다. 순수 함수. */
export function annotate(items: SignalItem[], events: SignalEvent[], nowSec: number): void {
  const byTicker = new Map<string, SignalEvent[]>();
  for (const e of events) {
    const arr = byTicker.get(e.ticker);
    if (arr) arr.push(e); else byTicker.set(e.ticker, [e]);
  }
  for (const it of items) {
    const evs = (byTicker.get(it.ticker) ?? []).slice().sort((a, b) => a.detected_at - b.detected_at);
    const day = evs.filter(e => e.detected_at >= nowSec - 86_400 && e.stage !== "unrelated");
    if (!day.length) continue;
    it.first_seen = day[0].detected_at;
    const cur = [...day].reverse().find(e => e.stage === it.stage);
    it.stage_since = cur?.detected_at ?? null;
    const before = cur ? day.filter(e => e.detected_at < cur.detected_at) : day;
    const prevEv = before.length ? before[before.length - 1] : null;
    it.prev_stage = prevEv && prevEv.stage !== it.stage ? (prevEv.stage as Stage) : null;
    const withNews = [...day].reverse().find(e => e.news != null);
    if (withNews) {
      it.news = withNews.news as SignalItem["news"];
      it.news_title = withNews.news_title;
      it.news_url = withNews.news_url;
    }
  }
}

const LEVEL_ORDER: Record<Level, number> = { strong: 0, surge: 1, watch: 2 };
/** 정렬: 등급 → 가속 중 → ratio. 관찰은 UI 가 따로 접어 둔다. */
export function compareItems(a: SignalItem, b: SignalItem): number {
  return LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]
    || Number(b.flags.includes("accelerating")) - Number(a.flags.includes("accelerating"))
    || b.ratio - a.ratio;
}

function round2(v: number): number { return Math.round(v * 100) / 100; }

/** /api/signals 응답 — 최신 계산 결과 + FINRA 숏 비중. 아직 계산 전이면 한 번 돌린다. */
export async function getSignals(): Promise<SignalsPayload> {
  if (!latest || Date.now() - latestAt > MAX_AGE_MS) {
    try {
      await runOnce();
    } catch (e) {
      if (!latest) throw e;
      console.warn("[signals] 재계산 실패 — 직전 결과로 응답:", e instanceof Error ? e.message : e);
    }
  }
  const p = latest!;
  const finra = peekFinraShortMap();
  const short = (t: string) => finra?.map.get(t)?.short_vol_pct ?? null;
  const onBoard = new Set(boardSurges(p.items).top);
  return {
    ...p,
    items: p.items.map(i => ({ ...i, short_vol_pct: short(i.ticker), ...(onBoard.has(i) ? { related: peekRelated(i.ticker) } : {}) })),
    unrelated: p.unrelated.map(u => ({ ...u, short_vol_pct: short(u.ticker) })),
  };
}

/** 쓸 출처를 고르고 그 출처의 평소값으로 계산한다. */
async function computeResolved(): Promise<SignalsPayload> {
  if (depsOverride) return computeSignals(depsOverride);
  const p = await computeReal();
  // 기다리지 않는다 — 소식 출처가 느려도 신호는 바로 나간다
  void refreshRelated(boardSurges(p.items).top).catch(e => console.warn("[signals] 관련 소식 조회 실패:", e instanceof Error ? e.message : e));
  return p;
}

async function computeReal(): Promise<SignalsPayload> {
  const { items, source } = await resolveMentions("all-stocks");
  const fetchMentions = async () => items;
  if (source.id === "apewisdom") return computeSignals({ ...REAL, fetchMentions }, Date.now(), source);
  const table = await tradestieBaseline();
  return computeSignals({ ...REAL, fetchMentions, baseline: () => table }, Date.now(), source);
}

let inflight: Promise<SignalsPayload> | null = null;
/** 계산 합치기 — 폴러와 첫 요청이 동시에 돌지 않게. */
function runOnce(): Promise<SignalsPayload> {
  if (!inflight) inflight = computeResolved().finally(() => { inflight = null; });
  return inflight;
}

// ── 폴링 루프 ──

let failStreak = 0;

/** 폴러 기동 — 멱등. SIGNAL_WATCH=0 이면 끈다(요청 때 1회 계산은 그대로 동작). */
export function ensureSignalWatch(): void {
  const g = globalThis as { __radditSignalWatch?: boolean };
  if (g.__radditSignalWatch) return;
  if (process.env.SIGNAL_WATCH === "0") return;
  g.__radditSignalWatch = true;
  console.log("[signals] 언급 급증 신호 시작 (장중 90초 · 장외 10분)");

  const tick = async () => {
    let delay: number = isMarketWindow() ? SIGNAL.POLL_MS : SIGNAL.IDLE_POLL_MS;
    try {
      await runOnce();
      failStreak = 0;
    } catch (e) {
      failStreak++;
      console.error(`[signals] 계산 실패 (${failStreak}연속):`, e instanceof Error ? e.message : e);
      if (failStreak >= 3) delay = 600_000;
    }
    setTimeout(tick, delay).unref?.();
  };
  setTimeout(tick, 15_000).unref?.(); // 급등(5초)·이력(10초) 폴러와 겹치지 않게

  // 장외 시간엔 전체 계산이 10분 간격이라, 지도 실시간 점만 2분마다 언급으로 새로 고친다.
  // 30초마다 나이만 보고, 마지막 계산(전체든 언급만이든)이 2분을 넘었을 때만 받는다.
  const liveTick = async () => {
    if (!isMarketWindow() && Date.now() / 1000 - liveTs >= SIGNAL.LIVE_IDLE_MS / 1000) {
      try { await refreshLive(); } catch (e) {
        console.warn("[signals] 실시간 점 갱신 실패:", e instanceof Error ? e.message : e);
      }
    }
    setTimeout(liveTick, 30_000).unref?.();
  };
  setTimeout(liveTick, 45_000).unref?.();
}
