/**
 * 토스증권 Open API — 호가 공급원 (#112).
 *
 * 야후 v7/quote 의 bid/ask 는 쓸 수 없다는 것이 실측으로 확인됐다. 2026-08-27
 * 프리마켓 15종목 비교에서 야후는 9종목이 결손, 1종목이 bid>ask 역전, 평균
 * 스프레드 9.85%(PLTR 47.5%)였고 같은 시각 토스는 결손 2·역전 0·평균 0.26%였다.
 * AAPL 은 야후가 314.80/315.97 을 줬지만 실제 체결가는 310.34 였다.
 *
 * **그래서 여기서 못 받은 종목은 야후로 폴백하지 않는다.** 체결 모델에는 없는
 * 값(null)이 틀린 값보다 안전하다 — 유령 스프레드는 그대로 가짜 손익이 된다.
 *
 * 주문은 붙이지 않는다. 토스에는 모의투자가 없어 실계좌 직결이고, 모의 단계는
 * KIS 가 맡는다(radbot).
 */

const BASE = "https://openapi.tossinvest.com";

/** MARKET_DATA 그룹은 15 TPS. 1,000 종목이면 약 70초 — 1시간 격자에는 넉넉하다. */
const MARKET_DATA_TPS = 15;
const MIN_INTERVAL_MS = 1000 / MARKET_DATA_TPS;

/** 만료 직전 토큰으로 요청이 나가지 않게 앞당겨 갱신한다. */
const TOKEN_SKEW_MS = 60_000;
/**
 * 응답에 expires_in 이 없거나 읽을 수 없을 때의 수명. 예전엔 0 으로 두어 호출마다 새 토큰을
 * 받았다(감사 C-10, AUTH 5 TPS). 실측 수명은 24시간이라 30분은 보수적인 값이다.
 */
const DEFAULT_TOKEN_TTL_SEC = 30 * 60;

export interface TossBidAsk {
  bid: number | null;
  ask: number | null;
  bid_size: number | null;
  ask_size: number | null;
}

export interface TossCredentials {
  clientId: string;
  clientSecret: string;
}

/** 값 없음을 null 로 접는다. 가격은 0 이하를 값 없음으로 본다(야후 priceOrNull 과 같은 규칙). */
function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}
function price(v: unknown): number | null {
  const n = num(v);
  return n != null && n > 0 ? n : null;
}

/** 호가 응답 → 최우선 호가 1단계. 체결 모델은 그 이상 깊이를 쓰지 않는다. */
export function parseOrderbook(json: any): TossBidAsk {
  const bid = json?.result?.bids?.[0];
  const ask = json?.result?.asks?.[0];
  return {
    bid: price(bid?.price),
    ask: price(ask?.price),
    bid_size: num(bid?.volume),
    ask_size: num(ask?.volume),
  };
}

export interface TokenDeps {
  fetch: typeof globalThis.fetch;
  now: () => number;
}

/**
 * 토큰 발급기. 토큰 수명이 24시간이라 매 수집 주기마다 새로 받을 이유가 없고,
 * AUTH 그룹은 5 TPS 라 낭비할 여유도 없다.
 *
 * 실패는 던지지 않고 null 이다 — 호가를 못 받는 것은 수집 주기 하나를 비우는
 * 일이지 수집기를 멈출 일이 아니다.
 */
export function makeTossTokenSource(
  creds: TossCredentials,
  deps: TokenDeps = { fetch: globalThis.fetch, now: () => Date.now() },
): () => Promise<string | null> {
  let cached: { token: string; expiresAt: number } | null = null;

  return async () => {
    if (cached && cached.expiresAt - TOKEN_SKEW_MS > deps.now()) return cached.token;
    try {
      const res = await deps.fetch(`${BASE}/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return null;
      const j: any = await res.json();
      const token = typeof j?.access_token === "string" ? j.access_token : null;
      if (!token) return null;
      const ttl = num(j.expires_in);
      cached = { token, expiresAt: deps.now() + (ttl != null && ttl > 0 ? ttl : DEFAULT_TOKEN_TTL_SEC) * 1000 };
      return token;
    } catch {
      return null; // 캐시를 건드리지 않으므로 다음 호출에서 다시 시도한다
    }
  };
}

export interface OrderbookDeps {
  fetch: typeof globalThis.fetch;
  token: () => Promise<string | null>;
  sleep: (ms: number) => Promise<void>;
}

/**
 * 종목별 호가 조회. `/api/v1/orderbook` 은 **한 번에 한 종목만** 받는다
 * (현재가 `/prices` 와 달리 배치가 없다).
 *
 * 실패한 종목은 Map 에서 빠질 뿐 나머지 수집을 막지 않는다. 상장폐지·티커
 * 오인식으로 404(stock-not-found) 가 나는 종목이 실제로 섞여 있다.
 */
export async function fetchTossOrderbooks(
  tickers: string[],
  deps: OrderbookDeps,
): Promise<Map<string, TossBidAsk>> {
  const out = new Map<string, TossBidAsk>();
  if (!tickers.length) return out;

  const token = await deps.token();
  if (!token) return out;
  const headers = { Authorization: `Bearer ${token}` };

  for (const ticker of tickers) {
    await deps.sleep(MIN_INTERVAL_MS);
    try {
      const res = await deps.fetch(
        `${BASE}/api/v1/orderbook?symbol=${encodeURIComponent(ticker)}`,
        { headers, signal: AbortSignal.timeout(10_000) },
      );
      if (!res.ok) continue; // 404·429 등 — 이 종목만 이번 주기 결손
      out.set(ticker, parseOrderbook(await res.json()));
    } catch {
      // 타임아웃·네트워크 오류 — 이 종목만 건너뛴다
    }
  }
  return out;
}
