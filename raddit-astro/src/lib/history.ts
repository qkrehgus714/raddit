/**
 * 언급·시세 이력 수집 (#112) — 자동매매 0단계.
 *
 * ApeWisdom 은 현재 스냅샷만 주고 raddit 은 그것을 어디에도 저장하지 않아,
 * "언급이 튄 다음 날 주가가 어떻게 됐나"를 확인할 데이터가 없다. 데이터는
 * 기다린 만큼만 쌓이므로 전략 정의보다 먼저 켠다.
 *
 * 저장 계층은 db.ts 가 맡는다. 이 파일은 업스트림과 스키마를 잇기만 한다.
 */

import type { DatabaseSync } from "node:sqlite";
import { getDb } from "./db";
import * as up from "./upstream";
import type { MentionItem, SpikeQuote } from "./upstream";
import { fetchTossOrderbooks, makeTossTokenSource, type TossBidAsk } from "./toss";

export const HISTORY = {
  POLL_MS: 3_600_000,       // 1시간 — ApeWisdom 집계 구간이 수시간 단위라 그보다 짧게 돌 이유가 없다
  /**
   * 시각당 저장할 상위 종목 수. 3000 = `fetchMentions` 의 페이지 상한(30 × 100)이라
   * 사실상 **ApeWisdom 이 준 전부**다.
   *
   * 원래 200 이었다. 2026-09-19 실측으로 all-stocks 가 926종목인데 그중 $5 미만 114개 중
   * 92개가 200위 밖이었다 — 매시간 받아 놓고 버리고 있었다. 저가주 가설(radbot sub5·
   * sub1)을 검증하려면 그쪽이 필요하다. radbot 의 대조군과 ② 스터디는 `universeTopN: 200`
   * 으로 예전 모집단을 그대로 본다.
   *
   * 깊은 순위는 언급수 중앙값이 1회라 증가율이 노이즈다. 그 필터는 수집이 아니라 radbot
   * 진입 조건(`minMentions`)에서 건다 — 수집 단계에서 버리면 되살릴 수 없다.
   */
  TOP_N: 3000,
  /**
   * 상위에서 밀려난 뒤에도 시세를 계속 받는 기간(일).
   *
   * **생존 편향을 막는 값이다.** 시세 대상을 상위 200 에 묶어 두면, 언급이 튄 뒤
   * 관심이 식어 밀려난 종목은 며칠 뒤 종가가 통째로 사라진다. 이벤트 스터디는
   * D 와 D+N 종가가 둘 다 있어야 수익률을 내므로 그런 종목은 표본에서 조용히
   * 빠지고 — 관심이 식는 것과 주가가 빠지는 것은 무관하지 않다.
   *
   * 10 인 이유: 스터디 최장 구간이 +5 캘린더일이고, 앵커(D)는 신호 이후 첫 세션이라
   * 금요일 저녁 신호면 월요일까지 3일이 밀린다. 3+5=8 에 연휴 여유를 더했다.
   */
  QUOTE_FOLLOW_DAYS: 10,
  START_DELAY_MS: 10_000,   // 기동 직후 요청 처리 방해 방지 (급등 폴러 5초와 겹치지 않게)
  /**
   * 정시에서 이만큼 지난 뒤 수집한다.
   *
   * 0 으로 두면 시계 오차나 스케줄러 지연으로 직전 시간대에 떨어질 수 있다.
   * `hourBucket` 이 내림하므로 그러면 같은 버킷을 두 번 쓰고 다음 버킷은 빈다.
   */
  HOUR_OFFSET_MS: 30_000,
  /**
   * 실패 후 첫 재시도까지. 연속 실패마다 배로 늘어난다(5·10·20분).
   *
   * **정상 주기보다 짧아야 의미가 있다.** 이 값은 `spike.ts` 에서 그대로 옮겨온
   * 10분이었는데, 거기서는 폴링이 90초라 10분이 진짜 백오프였다. 여기서는 주기가
   * 1시간이라 10분은 오히려 더 촘촘한 값이고, 게다가 `failStreak >= 3` 에서만
   * 걸려서 1~2회 실패에는 재시도가 아예 없었다. 그 시각 버킷은 영구 손실됐다.
   */
  FAIL_RETRY_MS: 300_000,
} as const;

/**
 * 수집 시각을 정시로 내린 epoch sec.
 *
 * 13:00:04 에 돌든 13:00:57 에 돌든 같은 값이어야 "t시점 언급 → t+24h 가격" 조인이
 * 시각 오차 없이 붙고, 재실행 멱등성도 여기서 나온다.
 */
export function hourBucket(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 3_600_000) * 3600;
}

/** 언급 스냅샷 저장. 돌려주는 값은 쓴 행 수. */
export function saveMentionSnap(db: DatabaseSync, ts: number, items: MentionItem[]): number {
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO mention_snap
     (ts, ticker, rank, mentions, upvotes, mentions_24h_ago, rank_24h_ago)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  let n = 0;
  db.exec("BEGIN");
  try {
    for (const it of items) {
      stmt.run(ts, it.ticker, it.rank, it.mentions, it.upvotes ?? null,
        it.mentions_24h_ago ?? null, it.rank_24h_ago ?? null);
      n++;
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return n;
}

/**
 * 최근 `days` 일 안에 언급에 잡혔던 종목. 시세를 계속 받을 대상을 고르는 데 쓴다.
 *
 * 메모리 Set 이 아니라 DB 를 읽는 이유: 수집기는 서버 기동마다 새로 뜬다.
 * 메모리에 들고 있으면 재기동할 때마다 추적 목록이 비어, 정작 그 사이 밀려난
 * 종목을 놓친다.
 *
 * 경계는 닫힌 구간(`>=`)이다. 반쯤 열어 두면 "10일" 이 실제로는 9일이 된다.
 */
export function recentTickers(
  db: DatabaseSync, ts: number, days: number = HISTORY.QUOTE_FOLLOW_DAYS,
): string[] {
  const rows = db.prepare(
    "SELECT DISTINCT ticker FROM mention_snap WHERE ts >= ?",
  ).all(ts - days * 86_400) as unknown as Array<{ ticker: string }>;
  return rows.map(r => r.ticker);
}

/** 시세 스냅샷 저장. 가격이 없는 종목은 남길 값이 없으므로 건너뛴다. */
export function saveQuoteSnap(db: DatabaseSync, ts: number, quotes: Map<string, SpikeQuote>): number {
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO quote_snap
     (ts, ticker, price, day_change_pct, volume, avg_vol_10d, market_state,
      bid, ask, bid_size, ask_size, ext_price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let n = 0;
  db.exec("BEGIN");
  try {
    for (const [ticker, q] of quotes) {
      if (q.price == null) continue;
      stmt.run(ts, ticker, q.price, q.day_change_pct ?? null, q.volume ?? null,
        q.avg_vol_10d ?? null, q.market_state ?? null,
        q.bid ?? null, q.ask ?? null, q.bid_size ?? null, q.ask_size ?? null, q.ext_price ?? null);
      n++;
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return n;
}

/** 업스트림 주입점 — 테스트가 실제 네트워크 없이 수집 흐름을 검증할 수 있게. */
export interface CollectDeps {
  fetchMentions: (filter: string) => Promise<MentionItem[]>;
  fetchSpikeQuotes: (tickers: string[]) => Promise<Map<string, SpikeQuote>>;
  /** 호가 공급원. 자격증명이 없으면 null — 그러면 호가 없이 시세만 쌓는다. */
  fetchOrderbooks: ((tickers: string[]) => Promise<Map<string, TossBidAsk>>) | null;
}

/**
 * 토스 자격증명은 선택이다. 없으면 호가 칸이 비고 나머지 수집은 그대로 돈다 —
 * 협업자 환경이나 CI 에서 키 없이도 수집기가 떠야 한다.
 */
function realOrderbookFetcher(): CollectDeps["fetchOrderbooks"] {
  const clientId = process.env.TOSS_CLIENT_ID?.trim();
  const clientSecret = process.env.TOSS_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    console.warn("[history] TOSS_CLIENT_ID/SECRET 이 없어 호가를 수집하지 않습니다.");
    return null;
  }
  const token = makeTossTokenSource({ clientId, clientSecret });
  const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  return (tickers) => fetchTossOrderbooks(tickers, { fetch: globalThis.fetch, token, sleep });
}

const REAL: CollectDeps = {
  fetchMentions: (filter) => up.fetchMentions(filter),
  fetchSpikeQuotes: (tickers) => up.fetchSpikeQuotes(tickers),
  fetchOrderbooks: realOrderbookFetcher(),
};

/**
 * 야후 시세에 토스 호가를 얹는다.
 *
 * **못 받은 종목은 야후 호가로 되돌아가지 않고 null 이다.** 야후 bid/ask 는 결손만이
 * 아니라 틀린 값을 준다 — 실측(2026-08-27 프리마켓)에서 bid>ask 역전과 47% 스프레드가
 * 나왔다. 체결 모델에 유령 스프레드가 들어가면 그대로 가짜 손익이 되므로, 없는 값이
 * 틀린 값보다 안전하다.
 */
export function applyTossBidAsk(
  quotes: Map<string, SpikeQuote>, books: Map<string, TossBidAsk>,
): Map<string, SpikeQuote> {
  const EMPTY: TossBidAsk = { bid: null, ask: null, bid_size: null, ask_size: null };
  const out = new Map<string, SpikeQuote>();
  for (const [ticker, q] of quotes) {
    out.set(ticker, { ...q, ...(books.get(ticker) ?? EMPTY) });
  }
  return out;
}

export interface CollectResult {
  ts: number;
  mentions: number;
  quotes: number;
}

/**
 * 티커 중복 제거. **ApeWisdom 이 페이지 간에 같은 티커를 중복으로 준다** —
 * 실측(2026-08-21) 상위 200 안에 CRWV·UMAC·GLP·RIVN 이 두 번씩 들어 있었다.
 *
 * 그대로 두면 INSERT OR REPLACE 가 조용히 덮어써서, 중복된 두 행의 언급 수가 다를 때
 * 어느 쪽이 남을지 임의가 된다. 저장 행 수도 시도 횟수와 어긋난다.
 * fetchMentions 가 언급 내림차순으로 정렬해 주므로 먼저 나온 쪽(=언급이 많은 쪽)을 남긴다.
 */
export function dedupeByTicker(items: MentionItem[]): MentionItem[] {
  const seen = new Set<string>();
  const out: MentionItem[] = [];
  for (const it of items) {
    if (seen.has(it.ticker)) continue;
    seen.add(it.ticker);
    out.push(it);
  }
  return out;
}

/**
 * 1회 수집. 언급을 먼저 저장하고 시세를 뒤에 붙인다.
 *
 * 두 저장을 각각 트랜잭션으로 감싸는 이유: 언급과 시세는 출처도 실패 양상도 다르다.
 * ApeWisdom 이 살아 있는데 야후가 죽는 일이 흔하다. 나눠 두면 **들어간 만큼 남는다.**
 * 언급 조회 실패는 그 주기에 남길 게 없다는 뜻이므로 던져서 폴러가 백오프하게 한다.
 */
export async function collectOnce(
  deps: CollectDeps = REAL, nowMs: number = Date.now(),
): Promise<CollectResult> {
  const ts = hourBucket(nowMs);
  const db = getDb();
  if (!db) return { ts, mentions: 0, quotes: 0 };

  const all = await deps.fetchMentions("all-stocks");
  // 자르기 전에 중복을 없앤다 — 나중에 없애면 TOP_N 이 실제로는 그보다 적어진다
  const items = dedupeByTicker(all).slice(0, HISTORY.TOP_N);
  const mentions = saveMentionSnap(db, ts, items);

  // 시세 대상 = 이번 회차 상위 ∪ 최근 창 안에 언급됐던 종목.
  // 상위에 묶어 두면 밀려난 종목의 D+N 종가가 사라져 표본이 생존 편향된다.
  // 언급은 넓히지 않는다 — 밀려난 종목의 언급이 없는 것은 결손이 아니라
  // "언급이 적다" 는 정보 자체이고, 0 을 채워 넣으면 받은 적 없는 값을 발명하는 것이다.
  const targets = [...new Set([...items.map(i => i.ticker), ...recentTickers(db, ts)])];

  let quotes = 0;
  try {
    const map = await deps.fetchSpikeQuotes(targets);
    // 호가만 토스로 갈아끼운다. 15 TPS 라 1,000종목이면 약 70초 — 1시간 격자에는 넉넉하다.
    const books = deps.fetchOrderbooks
      ? await deps.fetchOrderbooks([...map.keys()]).catch((e) => {
          console.warn("[history] 토스 호가 실패 (시세는 저장됨):", e instanceof Error ? e.message : e);
          return new Map<string, TossBidAsk>();
        })
      : new Map<string, TossBidAsk>();
    quotes = saveQuoteSnap(db, ts, applyTossBidAsk(map, books));
  } catch (e) {
    // 시세만 실패 — 언급은 이미 저장됐다. 다음 주기에 다시 시도한다.
    console.warn("[history] 시세 수집 실패 (언급은 저장됨):", e instanceof Error ? e.message : e);
  }
  return { ts, mentions, quotes };
}

// ── 폴링 루프 ──

/**
 * 다음 수집까지 기다릴 시간.
 *
 * **경과 시간이 아니라 절대 시각에 맞춘다.** 예전에는 수집이 끝난 뒤
 * `setTimeout(tick, POLL_MS)` 를 걸어서 주기가 "1시간 + 수집 시간" 이었다.
 * 실측 62.3분/회로 하루 55분씩 밀렸고, 밀림이 1시간을 넘는 순간 정시 버킷 하나가
 * 통째로 건너뛰어졌다. `hourBucket` 이 정시로 내림하므로 격자에서 밀리는 것은
 * 그대로 결손이 된다.
 *
 * 실패했으면 다음 정시까지 기다리지 않고 **같은 버킷 안에서** 다시 시도한다.
 * 다만 재시도가 정시를 넘어가면 다음 버킷만 늦출 뿐이라 거기서 잘라낸다.
 *
 * `doneTs`(방금 저장한 버킷)를 주면, 수집이 정시를 넘겨 끝났을 때 새 버킷을 바로 받는다.
 * 15:59 기동 수집이 16:02 에 끝나 17시까지 기다리는 바람에 16시 칸이 빈 적이 있다(12-10).
 */
export function nextDelayMs(failStreak: number, nowMs: number, doneTs?: number): number {
  const toNextTick = HISTORY.POLL_MS - (nowMs % HISTORY.POLL_MS) + HISTORY.HOUR_OFFSET_MS;
  if (failStreak <= 0) {
    if (doneTs == null || hourBucket(nowMs) <= doneTs) return toNextTick;
    return Math.max(1_000, HISTORY.HOUR_OFFSET_MS - (nowMs % HISTORY.POLL_MS));
  }
  const retry = HISTORY.FAIL_RETRY_MS * 2 ** (failStreak - 1);
  return Math.min(retry, toNextTick);
}

let failStreak = 0;

/**
 * 이 환경에서 수집을 돌릴지. **기본은 끈다 — `HISTORY_COLLECT=1` 일 때만 켠다** (D11).
 *
 * dev 와 prod 가 같은 Lightsail 인스턴스에서 돈다. 둘 다 수집하면 ApeWisdom·야후·토스
 * 호출이 두 배가 되고 같은 데이터가 두 벌 쌓인다(감사 A-7). 그래서 켤 환경 하나에만
 * 명시적으로 값을 준다. 개발자 PC 나 CI 도 값이 없으면 조용히 꺼진다.
 */
export function historyCollectEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.HISTORY_COLLECT === "1";
}

/** 수집기 기동 — 멱등. 미들웨어가 요청마다 부르지만 globalThis 가드로 1회만. */
export function ensureHistoryCollect(): void {
  const g = globalThis as { __radditHistoryCollect?: boolean };
  if (g.__radditHistoryCollect) return;
  if (!historyCollectEnabled()) return;
  if (!getDb()) return; // 저장소가 없으면 아예 켜지 않는다 (경고는 getDb 가 이미 남겼다)
  g.__radditHistoryCollect = true;
  console.log("[history] 이력 수집 시작 (매시 정시)");

  const tick = async () => {
    let doneTs: number | undefined;
    try {
      const r = await collectOnce();
      failStreak = 0;
      doneTs = r.ts;
      console.log(`[history] ts=${r.ts} 언급 ${r.mentions} · 시세 ${r.quotes}`);
    } catch (e) {
      failStreak++;
      console.error(`[history] 수집 실패 (${failStreak}연속):`, e instanceof Error ? e.message : e);
    }
    setTimeout(tick, nextDelayMs(failStreak, Date.now(), doneTs)).unref?.();
  };
  setTimeout(tick, HISTORY.START_DELAY_MS).unref?.();
}
