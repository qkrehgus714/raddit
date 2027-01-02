/**
 * 외부 API 클라이언트 — ApeWisdom · Yahoo Finance · 레딧 RPC.
 *
 * Astro 마이그레이션: Next.js fetch revalidate → 순수 fetch.
 * 캐싱은 인메모리 TTL (lib/cache.ts)이 담당.
 */
import { decodeEntities } from "./format";
import type { Point } from "./indicators";
import { RANGE_SPEC } from "./indicators";
import { TtlCache } from "./cache";
import { etDay } from "./tz";

const APEWISDOM_URL = (filter: string, page: number) =>
  `https://apewisdom.io/api/v1.0/filter/${filter}/page/${page}`;
const YAHOO_URL = (ticker: string) =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`;
const YAHOO_QUOTE_URL = (ticker: string) =>
  // overnightPrice=true: 23/5 거래(2026-12-06~) 야간 세션을 받는다. 붙이지 않으면 야간 시각이
  // marketState=PREPRE 로 오고 overnightMarketPrice 가 빠진다 (실측 2026-12-07 ET 00:30).
  `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(ticker)}&overnightPrice=true`;
const NEWS_SEARCH_URL = (q: string, n: number) =>
  `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=0&newsCount=${n}`;
const SYMBOL_SEARCH_URL = (q: string) =>
  `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`;
const STOCKTWITS_URL = (ticker: string) =>
  `https://api.stocktwits.com/api/2/streams/symbol/${encodeURIComponent(ticker)}.json?limit=30`;

const REDDIT_RPC_URL = process.env.REDDIT_RPC_URL?.replace(/\/$/, "");
const REDDIT_RPC_KEY = process.env.REDDIT_RPC_KEY;

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

async function getJson(url: string, init?: { headers?: Record<string, string> }): Promise<any> {
  const res = await fetch(url, {
    headers: { "User-Agent": BROWSER_UA, ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`업스트림 응답 ${res.status} (${new URL(url).hostname})`);
  return res.json();
}

// Yahoo v7/quote 인증 (쿠키 + crumb)
let yahooAuth: { cookie: string; crumb: string; expiresAt: number } | null = null;
let yahooAuthPromise: Promise<{ cookie: string; crumb: string }> | null = null;

async function bootstrapYahooAuth(): Promise<{ cookie: string; crumb: string }> {
  const cookieRes = await fetch("https://fc.yahoo.com", { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(10000) });
  const cookie = cookieRes.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
  const crumbRes = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
    headers: { "User-Agent": BROWSER_UA, Cookie: cookie },
    signal: AbortSignal.timeout(10000),
  });
  if (!crumbRes.ok) throw new Error(`Yahoo crumb 발급 실패 ${crumbRes.status}`);
  const crumb = await crumbRes.text();
  const auth = { cookie, crumb, expiresAt: Date.now() + 3600_000 };
  yahooAuth = auth;
  return auth;
}

async function getYahooAuth(): Promise<{ cookie: string; crumb: string }> {
  if (yahooAuth && yahooAuth.expiresAt > Date.now()) return yahooAuth;
  if (!yahooAuthPromise) yahooAuthPromise = bootstrapYahooAuth().finally(() => { yahooAuthPromise = null; });
  return yahooAuthPromise;
}

export interface MentionItem {
  rank: number;
  ticker: string;
  name?: string;
  mentions: number;
  /** 업보트를 주지 않는 출처면 null (mentionSource.ts) */
  upvotes: number | null;
  rank_24h_ago?: number;
  mentions_24h_ago?: number;
  quote?: Quote | null;
  buy_ratio_pct?: number | null;
  bidAskTotal?: number | null;
  themes?: string[];
}

/**
 * ApeWisdom 크립토 필터는 티커를 "BTC.X" 형식으로 준다. Yahoo Finance 크립토
 * 심볼("BTC-USD")로 변환해야 차트·시세 조회가 그대로 재사용된다 (#93).
 */
function apeWisdomCryptoTicker(raw: string): string {
  return raw.replace(/\.X$/i, "-USD");
}

interface MentionsResult {
  items: MentionItem[];
  missingPages: number;   // 실패한 페이지 수 — 0 이 아니면 짧게만 캐시한다
}

/**
 * ApeWisdom 전 페이지 수집. 1페이지(총 페이지 수를 알려 주는 곳)는 실패하면 던지고,
 * 나머지는 **받은 만큼만** 쓴다 (B-3). 예전에는 Promise.all 이라 30페이지 중 하나만
 * 실패해도 목록 전체가 날아갔다.
 */
async function fetchMentionsUncached(filter: string, market: "stocks" | "crypto"): Promise<MentionsResult> {
  const first = await getJson(APEWISDOM_URL(filter, 1));
  let results: MentionItem[] = first.results ?? [];
  const pages = Math.min(Number(first.pages) || 1, 30);
  const rest = await Promise.allSettled(
    Array.from({ length: pages - 1 }, (_, i) => getJson(APEWISDOM_URL(filter, i + 2))),
  );
  let missingPages = 0;
  for (const r of rest) {
    if (r.status === "fulfilled") results = results.concat(r.value.results ?? []);
    else missingPages++;
  }
  if (missingPages) {
    console.warn(`[mentions] ${filter}: ${pages}페이지 중 ${missingPages}페이지 실패 — 받은 만큼만 사용`);
  }
  if (market === "crypto") {
    for (const r of results) r.ticker = apeWisdomCryptoTicker(r.ticker);
  }
  results = dedupeByTicker(results);
  // name 은 HTML 엔티티가 이스케이프된 채로 온다(S&amp;P) — 목록·신호·상세 모두 여기서 한 번 푼다
  for (const r of results) if (r.name) r.name = decodeEntities(r.name);
  results.sort((a, b) => b.mentions - a.mentions);
  return { items: results, missingPages };
}

/**
 * 같은 티커가 여러 번 실리면 순위가 앞선(rank 가 작은) 한 건만 남긴다. 순서는 처음 나온 자리.
 *
 * ApeWisdom 은 언급 수가 같은 종목들의 순서를 페이지 요청마다 다르게 정한다. 동점 구간이
 * 페이지 경계에 걸리면 같은 종목이 1·2페이지에 모두 실리고(실측 2026-12-10: BULL 1p rank 96 ·
 * 2p rank 114, LAES 97 · 113), 그만큼 다른 동점 종목은 어느 페이지에도 안 실린다. 빠진 종목은
 * 되찾을 수 없지만, 겹친 종목을 그대로 이어 붙이면 목록·신호에 같은 종목이 두 줄로 나온다.
 */
function dedupeByTicker(items: MentionItem[]): MentionItem[] {
  const byTicker = new Map<string, number>();
  const out: MentionItem[] = [];
  for (const it of items) {
    const at = byTicker.get(it.ticker);
    if (at == null) { byTicker.set(it.ticker, out.length); out.push(it); continue; }
    if (it.rank < out[at].rank) out[at] = it;
  }
  return out;
}

/**
 * fetchMentions 공유 캐시 (B-3). data·hype·spike·history·signals 가 각자 부르던 것을
 * 60초 동안 한 번으로 합친다. 일부 페이지가 빠진 결과는 10초만 캐시해 곧 다시 시도한다.
 */
export const MENTIONS_TTL_MS = 60_000;
const MENTIONS_PARTIAL_TTL_MS = 10_000;
let mentionsCache = new TtlCache<MentionsResult>(MENTIONS_TTL_MS, 60_000, 20);

/** 테스트 전용 — 캐시 초기화. */
export function _resetMentionsCache(): void {
  mentionsCache = new TtlCache<MentionsResult>(MENTIONS_TTL_MS, 60_000, 20);
}

/**
 * 언급 목록 (mentions 내림차순). **호출자마다 얕은 복사본을 준다** — 호출자들이
 * 항목에 quote·themes 를 붙이므로, 공유 객체를 그대로 주면 서로의 변형이 섞인다.
 */
export async function fetchMentions(filter: string, market: "stocks" | "crypto" = "stocks"): Promise<MentionItem[]> {
  const r = await mentionsCache.getOrCompute(
    `${market}|${filter}`,
    () => fetchMentionsUncached(filter, market),
    { ttlFor: v => (v.missingPages ? MENTIONS_PARTIAL_TTL_MS : MENTIONS_TTL_MS) },
  );
  return r.items.map(it => ({ ...it }));
}

export interface Quote {
  price: number;
  day_change_pct: number | null;
  volume: number | null;
  type?: string | null;
  exchange?: string | null;
  // 장외 시세 (#111) — spark엔 없는 필드라 attachBidAskBatch(v7/quote)에서 채운다
  market_state?: string | null;
  ext_price?: number | null;
  ext_change_pct?: number | null;
}

/**
 * Yahoo spark 배치 API로 여러 티커의 시세를 한 번에 조회 (비인증, chunkSize 심볼/요청).
 * v8/chart per-ticker 대비 요청 수를 chunkSize 배 절감. 청크 단위 실패는 해당 청크만 skip.
 */
const SPARK_URL = (symbols: string) =>
  `https://query1.finance.yahoo.com/v7/finance/spark?symbols=${encodeURIComponent(symbols)}&range=1d&interval=1d`;

export async function attachQuotesBatch(items: MentionItem[], chunkSize = 20, concurrency = 5): Promise<void> {
  const chunks: MentionItem[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) chunks.push(items.slice(i, i + chunkSize));
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      try {
        const data = await getJson(SPARK_URL(chunk.map(c => c.ticker).join(",")));
        const metaByTicker = new Map<string, any>();
        for (const r of data?.spark?.result ?? []) {
          const meta = r.response?.[0]?.meta;
          if (meta?.regularMarketPrice != null) metaByTicker.set(r.symbol, meta);
        }
        for (const c of chunk) {
          const meta = metaByTicker.get(c.ticker);
          if (!meta) continue;
          const price = meta.regularMarketPrice;
          const prev = meta.chartPreviousClose ?? meta.previousClose;
          c.quote = {
            price,
            day_change_pct: prev ? ((price - prev) / prev) * 100 : null,
            volume: meta.regularMarketVolume ?? null,
            type: meta.instrumentType ?? null,
            exchange: meta.exchangeName ?? null,
          };
        }
      } catch {
        // 청크 실패(레이트리밋 등) 시 해당 청크만 skip
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
}

export interface BidAsk {
  bid: number | null;
  ask: number | null;
  bid_size: number | null;
  ask_size: number | null;
  buy_ratio_pct: number | null;
}

/**
 * 호가 가격을 읽는다. **0 이하는 가격이 아니라 "값 없음"이다.**
 *
 * 야후는 호가가 없을 때 0 을 준다 — 유동성이 없어서가 아니다. 실측(2026-08-27)에서
 * JPM·MCD·SGOV 처럼 거래량이 수십만~천만 주인 종목도 정규장에 bid 나 ask 가 0 이었다.
 * $0 매수호가는 존재할 수 없으므로 그대로 저장하면 백테스트 체결 모델이 **공짜로
 * 샀다**고 계산하고 스프레드가 음수가 된다. 없는 값은 없다고 적는다.
 *
 * 잔량은 이 함수를 거치지 않는다. 잔량 0 은 "매수 잔량 없음"이라는 실재하는 상태이고,
 * 매수 비중은 그 자체로 별개 신호이기 때문이다.
 */
function priceOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

export function parseBidAsk(q: any): BidAsk {
  const bidSize: number | null = q.bidSize ?? null;
  const askSize: number | null = q.askSize ?? null;
  const total = (bidSize ?? 0) + (askSize ?? 0);
  return {
    bid: priceOrNull(q.bid),
    ask: priceOrNull(q.ask),
    bid_size: bidSize,
    ask_size: askSize,
    buy_ratio_pct: total > 0 ? round4((bidSize! / total) * 100) : null,
  };
}

export interface ExtQuote {
  market_state: string | null;   // PRE · REGULAR · POST · POSTPOST · CLOSED · OVERNIGHT
  ext_price: number | null;      // 세션에 따른 장외 체결가
  ext_change_pct: number | null; // 정규장 종가 대비 장외 등락률 (%)
}

/**
 * v7/quote 응답 1건 → 장외(프리·애프터) 시세 (#111).
 *
 * 대시보드 등락률은 spark의 regularMarketPrice 기반인데, 이 값은 정규장에만
 * 갱신되고 장외에는 직전 종가에 고정된다. spark 응답에는 preMarket·postMarket
 * 필드가 아예 없어 장외 등락을 표현할 방법이 없으므로, 이미 호가잔량 조회로
 * v7/quote를 부르고 있는 경로에서 장외 필드를 함께 뽑아 쓴다 (추가 요청 0).
 *
 * 야간(OVERNIGHT, 23/5)도 같은 응답에 있다 — YAHOO_QUOTE_URL 이 overnightPrice=true 를
 * 붙이므로 overnightMarketPrice·overnightMarketChangePercent(정규장 종가 대비, Blue Ocean ATS
 * 체결가)가 온다. 야간가가 없을 때 지난 애프터 가격으로 대신하지 않는다 — parseSpikeQuote 와 같다.
 */
/** parseExtQuote 가 읽는 v7/quote 필드. 야후가 빼먹는 일이 잦아 전부 선택이다. */
export interface YahooExtQuoteFields {
  marketState?: string | null;
  regularMarketPrice?: number | null;
  preMarketPrice?: number | null;
  preMarketChangePercent?: number | null;
  postMarketPrice?: number | null;
  postMarketChangePercent?: number | null;
  overnightMarketPrice?: number | null;
  overnightMarketChangePercent?: number | null;
}

export function parseExtQuote(q: YahooExtQuoteFields): ExtQuote {
  const state: string | null = q.marketState ?? null;
  const pre = state === "PRE";
  const night = state === "OVERNIGHT";
  const post = ["POST", "POSTPOST", "CLOSED"].includes(state ?? "");
  const price: number | null =
    (pre ? q.preMarketPrice : night ? q.overnightMarketPrice : post ? q.postMarketPrice : null) ?? null;
  if (price == null) return { market_state: state, ext_price: null, ext_change_pct: null };
  // Yahoo가 changePercent를 누락하는 응답이 있어 정규장 종가 대비로 보완
  const rawPct: number | null =
    (pre ? q.preMarketChangePercent : night ? q.overnightMarketChangePercent : q.postMarketChangePercent)
    ?? (q.regularMarketPrice ? ((price - q.regularMarketPrice) / q.regularMarketPrice) * 100 : null);
  return {
    market_state: state,
    ext_price: round4(price),
    ext_change_pct: rawPct == null ? null : round4(rawPct),
  };
}

export async function fetchBidAsk(ticker: string, retry = true): Promise<BidAsk | null> {
  try {
    const { cookie, crumb } = await getYahooAuth();
    const url = `${YAHOO_QUOTE_URL(ticker)}&crumb=${encodeURIComponent(crumb)}`;
    const res = await fetch(url, {
      headers: { "User-Agent": BROWSER_UA, Cookie: cookie },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      if (retry) { yahooAuth = null; return fetchBidAsk(ticker, false); }
      return null;
    }
    const data = await res.json();
    const q = data.quoteResponse?.result?.[0];
    return q ? parseBidAsk(q) : null;
  } catch {
    return null;
  }
}
/**
 * 호가잔량(매수/매도) 비율을 v7/quote 배치로 조회해 items에 채운다 (crumb 인증).
 * 표시 대상(필터 후) items에만 호출 — 페니모드 ~18건, 전체모드 ~200건.
 * crumb 발급 실패/청크 실패 시 해당 건 buy_ratio_pct=null.
 */
export async function attachBidAskBatch(items: MentionItem[], chunkSize = 40, concurrency = 5): Promise<void> {
  if (!items.length) return;
  let auth: { cookie: string; crumb: string };
  try {
    auth = await getYahooAuth();
  } catch {
    return;
  }
  const fetchChunk = (chunk: MentionItem[], a: { cookie: string; crumb: string }) =>
    fetch(`${YAHOO_QUOTE_URL(chunk.map(c => c.ticker).join(","))}&crumb=${encodeURIComponent(a.crumb)}`, {
      headers: { "User-Agent": BROWSER_UA, Cookie: a.cookie },
      signal: AbortSignal.timeout(10000),
    });
  const applyChunk = (chunk: MentionItem[], data: any) => {
    const byTicker = new Map<string, any>();
    for (const q of data?.quoteResponse?.result ?? []) byTicker.set(q.symbol, q);
    for (const c of chunk) {
      const q = byTicker.get(c.ticker);
      if (!q) continue;
      const ba = parseBidAsk(q);
      c.buy_ratio_pct = ba.buy_ratio_pct;
      const total = (ba.bid_size ?? 0) + (ba.ask_size ?? 0);
      c.bidAskTotal = total > 0 ? total : null;
      // 같은 응답에 장외 시세도 들어 있어 추가 요청 없이 부착 (#111).
      // spark 실패로 quote가 없는 종목은 애초에 표시 대상이 아니므로 건너뛴다.
      if (c.quote) Object.assign(c.quote, parseExtQuote(q));
    }
  };
  const chunks: MentionItem[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) chunks.push(items.slice(i, i + chunkSize));
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      try {
        let res = await fetchChunk(chunk, auth);
        // crumb 조기 만료(401/403) 시 재발급 후 1회 재시도 — fetchBidAsk(단일)와 동일 패턴
        if (res.status === 401 || res.status === 403) {
          yahooAuth = null;
          try { auth = await getYahooAuth(); res = await fetchChunk(chunk, auth); } catch { continue; }
        }
        if (!res.ok) continue;
        applyChunk(chunk, await res.json());
      } catch {
        // 청크 실패 시 해당 청크 호가 null
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
}

// ── 테마 태그 (#85, #87, #89) ──
// GICS 섹터(#81)는 "AI"처럼 여러 산업에 걸친 테마를 표현할 수 없어, 큐레이션된
// 티커→테마 매핑으로 대체한다. 네트워크 호출이 없어 즉시 태깅되며, 한 티커가
// 여러 테마에 속할 수 있다(예: LOT=로터스 테크놀로지는 중국 전기차라 두 테마). 신규/편입 종목은
// 목록을 사람이 직접 갱신해야 한다.
const THEME_TICKERS: Record<string, string[]> = {
  "반도체": ["NVDA","AMD","INTC","TSM","AVGO","QCOM","MU","TXN","ARM","ASML","AMAT","LRCX","KLAC","MRVL","ON","NXPI","STM","SMCI","WOLF",
    "AAOI","AMKR","MRAM","SNDK","SNPS","TER","SOXL","SOXS","SOXX","SMH"],
  "AI": ["NVDA","MSFT","GOOGL","GOOG","META","AMZN","PLTR","AI","SMCI","AVGO","AMD","ORCL","CRM","IBM","SNOW","NOW","ARM",
    "CRWV","NBIS","IREN","APLD","DELL"],
  "우주": ["RKLB","LUNR","ASTS","SPCE","RDW","ASTR","LMT","BA","NOC","RTX","MAXR","IRDM","VSAT","GSAT",
    "SPCX","PL"],
  "바이오/제약": ["JNJ","LLY","PFE","RMD","ISRG","COO","SLS","DRTS"],
  "에너지/자원": ["AM","AR","BE","CVX","DTE","ES","ET","EU","FCEL","GLP","HP","HBM","AGI","OR","MP","NEE","NEXT","OXY",
    "PUMP","SMR","SO","GLD","SLV","TE","UUUU","USO","XOM","XLE","TAN","OKLO","BWXT","DC","GEV","BATL"],
  "전기차/배터리": ["TSLA","RIVN","GM","QS","VC","LOT"],
  "대마초": ["TLRY","CGC","ACB","SNDL","CRON","GRWG","CURLF","TCNNF","GTBIF"],
  "금융": ["HOOD","FCF","IBKR","MS","GS","MA","PYPL","TRV","ALL","GL","CIA","SOFI","MC","HSBC","BULL"],
  "암호화폐": ["MSTR","MARA","ANY"],
  "사이버보안": ["CRWD","PANW","NET","BB"],
  "양자컴퓨팅": ["RGTI","IONQ"],
  "로봇/드론": ["RR","ONDS","RCAT","AVAV"],
  "미디어/엔터": ["NFLX","RDDT","DJT","AMC","SNAP","NYT","IMAX","OUT"],
  "소비재/유통": ["WEN","KO","WMT","PG","GME","GO","DPZ","COST","YUM","CASY","MO","AS"],
  "모빌리티/여행": ["UBER","CVNA","GRAB","AAL","UP","BC"],
  "부동산": ["SMA","HR","OPEN","FOR"],
  "헬스케어서비스": ["UNH","WAY","NRC"],
  "기술/소프트웨어": ["ADBE","SAP","AAPL","UI","NOK","TDS","API","LINK","STX","WDC","YOU","IT","AZ"],
  "산업재/소재": ["CAT","GE","CC","DOW","IP","OI","SLND"],
  "중국기업": ["WB","IQ","BABA","JD","LOT"],
  "지수/섹터 ETF": ["SPY","QQQ","QQQM","VOO","VTI","VT","VXUS","IWM","TQQQ","SCHD","AVUV","XLK","VGT","WANT","JUST","DON"],
  "채권/현금성 ETF": ["BND","SGOV","IG"],
  "국가 ETF": ["KORU","EWY","YINN"],
};
// 크립토 테마 (#102) — 티커는 attachThemes에서 "-USD" 형식으로 들어오므로 키에 접미사를 붙인다.
const CRYPTO_THEME_TICKERS: Record<string, string[]> = {
  "레이어1": ["BTC","ETH","SOL","ADA","DOT","ATOM","NEAR","AVAX","ALGO","XLM","TRX","NEO","HBAR","ONE","APT","SUI","XMR","BNB"],
  "밈코인": ["DOGE","SHIB","BONK","TRUMP","PEPE","FLOKI","WIF","MEME"],
  "디파이": ["AAVE","UNI","LINK","MKR","COMP","LRC","BAL","CRV","SUSHI"],
  "스테이블코인": ["USDT","USDC","DAI","PAX","TUSD","FDUSD"],
  // 가격이 달러에 고정되지 않으므로 스테이블코인이 아니다(감사 C-4): WBTC=BTC 래핑, PAXG=금 1온스 연동
  "래핑·실물연동 토큰": ["WBTC","PAXG"],
  "AI코인": ["FET","AGIX","RNDR","TAO","OCEAN","GRT"],
};
const TICKER_THEMES = new Map<string, string[]>();
for (const [theme, tickers] of Object.entries(THEME_TICKERS)) {
  for (const ticker of tickers) {
    const arr = TICKER_THEMES.get(ticker);
    if (arr) arr.push(theme);
    else TICKER_THEMES.set(ticker, [theme]);
  }
}
for (const [theme, tickers] of Object.entries(CRYPTO_THEME_TICKERS)) {
  for (const base of tickers) {
    const ticker = `${base}-USD`;
    const arr = TICKER_THEMES.get(ticker);
    if (arr) arr.push(theme);
    else TICKER_THEMES.set(ticker, [theme]);
  }
}

/** items에 테마 태그를 채운다. 매핑에 없는 티커는 빈 배열. */
export function attachThemes(items: MentionItem[]): void {
  for (const it of items) {
    it.themes = TICKER_THEMES.get(it.ticker.toUpperCase()) ?? [];
  }
}

// ── 급등 탐지용 배치 시세 (#74) ──

export interface SpikeQuote {
  price: number | null;        // regularMarketPrice
  ext_price: number | null;    // 세션에 따른 pre/post/overnightMarket 가격
  volume: number | null;       // regularMarketVolume (당일 누적)
  avg_vol_10d: number | null;  // averageDailyVolume10Day
  market_state: string | null;
  name: string | null;
  // 일간 등락률 (#112). 급등 판정의 15분 구간 변화율과는 다른 값이고,
  // 이력·백테스트에는 일간이 필요하다. 같은 응답에 있어 추가 요청은 0.
  day_change_pct: number | null;
  // 호가 (#112). 페이퍼 트레이딩·백테스트의 체결 모델에 필요하다 — 현재가로 사고
  // 팔았다고 가정하면 실재하지 않는 스프레드가 수익으로 잡힌다. 페니주는 그 폭이 크다.
  // 호가는 소급해서 구할 수 없으므로 지금부터 같이 쌓아야 한다. 역시 같은 응답에 있다.
  bid: number | null;
  ask: number | null;
  bid_size: number | null;
  ask_size: number | null;
  // 종목 유형 (EQUITY·ETF 등). 언급 급증 신호(#128)의 ETF 꼬리표(D7)에 쓴다.
  quote_type: string | null;
  // 마지막 정규장 체결 시각(epoch sec). 야간 세션의 p1 기준(같은 날 저녁인지 자정 넘었는지)에 쓴다.
  regular_time: number | null;
}

/** v7 quote 응답 1건 → 급등 감지에 필요한 필드만. 세션에 따라 유효한 장외가 선택. */
export function parseSpikeQuote(q: any): SpikeQuote {
  const state: string | null = q.marketState ?? null;
  let ext: number | null = null;
  if (state === "PRE" && q.preMarketPrice != null) ext = q.preMarketPrice;
  // 야간 가격은 야후 기준 Blue Ocean ATS(BOATS) 체결가다. 없을 때 지난 애프터 가격으로
  // 대신하면 세션이 다른 두 가격이 섞이므로 비워 둔다.
  else if (state === "OVERNIGHT") ext = q.overnightMarketPrice ?? null;
  else if (["POST", "POSTPOST", "CLOSED"].includes(state ?? "") && q.postMarketPrice != null) {
    ext = q.postMarketPrice;
  }
  return {
    price: q.regularMarketPrice ?? null,
    ext_price: ext == null ? null : round4(ext),
    volume: q.regularMarketVolume ?? null,
    avg_vol_10d: q.averageDailyVolume10Day ?? null,
    market_state: state,
    name: q.shortName ?? q.longName ?? null,
    day_change_pct: q.regularMarketChangePercent ?? null,
    // 0 이하는 가격이 아니라 "값 없음"이다 — priceOrNull 주석 참고.
    bid: priceOrNull(q.bid),
    ask: priceOrNull(q.ask),
    bid_size: q.bidSize ?? null,
    ask_size: q.askSize ?? null,
    quote_type: q.quoteType ?? null,
    regular_time: q.regularMarketTime ?? null,
  };
}

/**
 * 급등 감시 대상 시세를 v7/quote 배치로 조회 (crumb 인증 — attachBidAskBatch와 동일 패턴).
 * 청크 실패는 해당 청크만 누락. crumb 발급 실패 시 빈 Map (폴러가 다음 주기에 재시도).
 */
export async function fetchSpikeQuotes(
  tickers: string[], chunkSize = 60,
): Promise<Map<string, SpikeQuote>> {
  const out = new Map<string, SpikeQuote>();
  if (!tickers.length) return out;
  let auth: { cookie: string; crumb: string };
  try {
    auth = await getYahooAuth();
  } catch {
    return out;
  }
  const fetchChunk = (chunk: string[], a: { cookie: string; crumb: string }) =>
    fetch(`${YAHOO_QUOTE_URL(chunk.join(","))}&crumb=${encodeURIComponent(a.crumb)}`, {
      headers: { "User-Agent": BROWSER_UA, Cookie: a.cookie },
      signal: AbortSignal.timeout(10000),
    });
  const chunks: string[][] = [];
  for (let i = 0; i < tickers.length; i += chunkSize) chunks.push(tickers.slice(i, i + chunkSize));
  for (const chunk of chunks) {
    try {
      let res = await fetchChunk(chunk, auth);
      if (res.status === 401 || res.status === 403) {
        yahooAuth = null;
        try { auth = await getYahooAuth(); res = await fetchChunk(chunk, auth); } catch { continue; }
      }
      if (!res.ok) continue;
      const data = await res.json();
      for (const q of data?.quoteResponse?.result ?? []) {
        if (q?.symbol) out.set(q.symbol, parseSpikeQuote(q));
      }
    } catch {
      // 청크 실패 — 해당 청크 티커는 이번 주기 스냅샷 없음
    }
  }
  return out;
}

// ── 레딧 밖 급등 (#128 P5) — Yahoo 예정 스크리너 · 일봉 종가 배치 ──

const SCREENER_URL = (scrId: string, count: number) =>
  `https://query1.finance.yahoo.com/v1/finance/screener/predefined/saved?scrIds=${encodeURIComponent(scrId)}&count=${count}`;

/** 스크리너 응답 → 심볼별 SpikeQuote. quotes[] 는 v7 quote 와 같은 형식이라 파서를 그대로 쓴다. */
export function parseScreener(raw: any): Map<string, SpikeQuote> {
  const out = new Map<string, SpikeQuote>();
  for (const q of raw?.finance?.result?.[0]?.quotes ?? []) {
    if (q?.symbol) out.set(q.symbol, parseSpikeQuote(q));
  }
  return out;
}

/**
 * Yahoo 예정 스크리너(day_gainers·small_cap_gainers 등). crumb 없이 응답한다(2026-12-03 실측).
 * 레딧 무관 축의 모집단이다(D10) — 언급 상위만 보면 가격만 오른 종목을 놓친다(A-6 #3).
 */
export async function fetchScreener(scrId: string, count = 50): Promise<Map<string, SpikeQuote>> {
  return parseScreener(await getJson(SCREENER_URL(scrId, count)));
}

/** spark 응답 → 심볼별 일봉 (t, c). 종가 null(진행 중인 오늘 봉 등)도 그대로 둔다. */
export function parseSparkCloses(raw: any): Map<string, Array<{ t: number; c: number | null }>> {
  const out = new Map<string, Array<{ t: number; c: number | null }>>();
  for (const r of raw?.spark?.result ?? []) {
    const resp = r?.response?.[0];
    const ts: number[] | undefined = resp?.timestamp;
    const closes: Array<number | null> | undefined = resp?.indicators?.quote?.[0]?.close;
    if (!r?.symbol || !ts || !closes) continue;
    out.set(r.symbol, ts.map((t, i) => ({ t, c: closes[i] ?? null })));
  }
  return out;
}

/**
 * 여러 종목의 최근 1개월 일봉 종가를 spark 배치로 (20심볼/요청). 5거래일 변화(p5)용.
 * 종목마다 v8 chart 를 부르면 수백 요청이 되므로 레딧 밖 급등 모집단에는 이것을 쓴다.
 * 청크 실패는 그 청크만 비운다.
 */
export async function fetchDailyClosesBatch(
  tickers: string[], chunkSize = 20,
): Promise<Map<string, Array<{ t: number; c: number | null }>>> {
  const out = new Map<string, Array<{ t: number; c: number | null }>>();
  for (let i = 0; i < tickers.length; i += chunkSize) {
    const chunk = tickers.slice(i, i + chunkSize);
    try {
      const url = `https://query1.finance.yahoo.com/v7/finance/spark?symbols=${encodeURIComponent(chunk.join(","))}&range=1mo&interval=1d`;
      for (const [k, v] of parseSparkCloses(await getJson(url))) out.set(k, v);
    } catch {
      // 청크 실패 — 해당 종목 p5 없음
    }
  }
  return out;
}

// ── 공매도 잔고 (#76) — Yahoo v10 quoteSummary, FINRA 격주 보고 기반(~2주 지연) ──

const YAHOO_QUOTESUMMARY_URL = (ticker: string) =>
  `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=defaultKeyStatistics`;

export interface ShortInterest {
  shares_short: number | null;        // sharesShort.raw
  shares_short_prior: number | null;  // sharesShortPriorMonth.raw (전월)
  short_ratio: number | null;         // shortRatio.raw (days to cover)
  short_pct_float: number | null;     // shortPercentOfFloat.raw × 100 (%)
  short_pct_out: number | null;       // sharesPercentSharesOut.raw × 100 (%) — float 왜곡 보정용 (#89)
  date_short_interest: number | null; // dateShortInterest.raw (epoch sec, 보고 기준일)
}

/** v10 quoteSummary 응답 → 공매도 필드만. 모든 필드 결손 허용(null). */
export function parseShortInterest(raw: any): ShortInterest {
  const ks = raw?.quoteSummary?.result?.[0]?.defaultKeyStatistics ?? {};
  const pctFloat = ks.shortPercentOfFloat?.raw;
  const pctOut = ks.sharesPercentSharesOut?.raw;
  return {
    shares_short: ks.sharesShort?.raw ?? null,
    shares_short_prior: ks.sharesShortPriorMonth?.raw ?? null,
    short_ratio: ks.shortRatio?.raw ?? null,
    short_pct_float: pctFloat != null ? round4(pctFloat * 100) : null,
    short_pct_out: pctOut != null ? round4(pctOut * 100) : null,
    date_short_interest: ks.dateShortInterest?.raw ?? null,
  };
}

/**
 * 공매도 잔고 조회 (crumb 인증 — fetchBidAsk 패턴). 401/403 시 재발급 후 1회 재시도.
 * fetchBidAsk와 달리 실패 시 throw — getShortData 의 allSettled 가 error 로 격리한다.
 */
export async function fetchShortInterest(ticker: string, retry = true): Promise<ShortInterest> {
  const { cookie, crumb } = await getYahooAuth();
  const url = `${YAHOO_QUOTESUMMARY_URL(ticker)}&crumb=${encodeURIComponent(crumb)}`;
  const res = await fetch(url, {
    headers: { "User-Agent": BROWSER_UA, Cookie: cookie },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    if (retry && (res.status === 401 || res.status === 403)) {
      yahooAuth = null;
      return fetchShortInterest(ticker, false);
    }
    throw new Error(`Yahoo quoteSummary 응답 ${res.status}`);
  }
  return parseShortInterest(await res.json());
}

// ── FINRA Reg SHO 일별 공매도 거래 비중 (#76 v2) — 무인증, 전 종목 단일 파일 ──

const FINRA_SHVOL_URL = (yyyymmdd: string) =>
  `https://cdn.finra.org/equity/regsho/daily/CNMSshvol${yyyymmdd}.txt`;

/**
 * 시도할 파일 날짜 후보 — ET 기준 당일부터 주말을 건너뛰며 최대 max개 (YYYYMMDD).
 * 당일 파일은 장 마감 후 저녁(~18시 ET) 게시 — 아직 없으면 404로 자연히 전일로 소급.
 */
export function finraDateCandidates(now: Date = new Date(), max = 5): string[] {
  const etToday = etDay(now.getTime() / 1000);
  const d = new Date(`${etToday}T00:00:00Z`);
  const out: string[] = [];
  while (out.length < max) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10).replace(/-/g, ""));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

/**
 * 파이프 구분 파일 파싱: Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market.
 * 헤더·형식 불일치·TotalVolume 0 행은 제외. short_vol_pct = Short/Total × 100.
 */
export function parseFinraShortVolume(
  text: string,
): Map<string, { short_vol_pct: number; total_volume: number }> {
  const map = new Map<string, { short_vol_pct: number; total_volume: number }>();
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split("|");
    if (parts.length < 5) continue;
    const symbol = parts[1];
    const sv = Number(parts[2]);
    const tv = Number(parts[4]);
    if (!symbol || symbol === "Symbol" || !Number.isFinite(sv) || !Number.isFinite(tv) || tv <= 0) continue;
    map.set(symbol, { short_vol_pct: round4((sv / tv) * 100), total_volume: tv });
  }
  return map;
}

export interface FinraShortVolume {
  date: string; // YYYYMMDD — 실제로 로드된 파일 날짜
  map: Map<string, { short_vol_pct: number; total_volume: number }>;
}

/**
 * 가장 최근 영업일 파일을 내려받아 파싱. 404(주말·휴일)는 다음 후보로 넘어가고
 * 5영업일 내 파일이 없으면 null. 그 외 HTTP 오류·네트워크 오류는 throw.
 */
export async function fetchFinraShortVolume(now: Date = new Date()): Promise<FinraShortVolume | null> {
  for (const date of finraDateCandidates(now)) {
    const res = await fetch(FINRA_SHVOL_URL(date), {
      headers: { "User-Agent": BROWSER_UA },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`FINRA Reg SHO 응답 ${res.status}`);
    const map = parseFinraShortVolume(await res.text());
    if (map.size) return { date, map };
  }
  return null;
}

// ── 내부자 매매 (#91) — Yahoo v10 quoteSummary, insiderTransactions·netSharePurchaseActivity ──

const YAHOO_INSIDER_URL = (ticker: string) =>
  `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=insiderTransactions,netSharePurchaseActivity`;

export interface InsiderTransaction {
  filer_name: string | null;   // filerName
  relation: string | null;     // filerRelation (예: "Chief Financial Officer")
  text: string | null;         // transactionText (예: "Sale at price 402.20 per share.")
  shares: number | null;       // shares.raw
  value: number | null;        // value.raw (거래 금액 — 결손 잦음)
  date: number | null;         // startDate.raw (epoch sec)
  kind: InsiderKind;           // transactionText 로 분류한 거래 유형
}

/**
 * 거래 유형 — Yahoo netSharePurchaseActivity 의 "buy" 는 시장 매수뿐 아니라 옵션 행사·
 * 주식 보상까지 합친 값이라, 화면에서 시장 매매와 구분할 수 있게 문구로 나눈다.
 */
export type InsiderKind = "sale" | "purchase" | "exercise" | "award" | "gift" | "other";

/** transactionText → 거래 유형. 빈 문자열(내용 미기재 공시)·미지 문구는 "other". */
export function classifyInsiderText(text: string | null | undefined): InsiderKind {
  const t = (text ?? "").toLowerCase();
  if (!t) return "other";
  if (t.includes("exercise") || t.includes("conversion")) return "exercise";
  if (t.includes("award") || t.includes("grant")) return "award";
  if (t.includes("gift")) return "gift";
  if (t.startsWith("sale")) return "sale";
  if (t.startsWith("purchase")) return "purchase";
  return "other";
}

export interface InsiderActivity {
  period: string | null;               // period (예: "6m")
  buy_count: number | null;            // buyInfoCount.raw
  buy_shares: number | null;           // buyInfoShares.raw
  sell_count: number | null;           // sellInfoCount.raw
  sell_shares: number | null;          // sellInfoShares.raw
  net_shares: number | null;           // netInfoShares.raw (순매수, 음수 = 순매도)
  net_pct_shares: number | null;       // netPercentInsiderShares.raw × 100 (%) — 지분 대비 변화율
  total_insider_shares: number | null; // totalInsiderShares.raw
}

export interface InsiderData {
  activity: InsiderActivity | null;
  transactions: InsiderTransaction[]; // 최신순 최대 5건
}

/** v10 quoteSummary 응답 → 내부자 매매 6개월 요약 + 최근 거래. 전 필드 결손 허용(null). */
export function parseInsider(raw: any): InsiderData {
  const result = raw?.quoteSummary?.result?.[0] ?? {};
  const act = result.netSharePurchaseActivity;
  const netPct = act?.netPercentInsiderShares?.raw;
  const activity: InsiderActivity | null = act ? {
    period: act.period ?? null,
    buy_count: act.buyInfoCount?.raw ?? null,
    buy_shares: act.buyInfoShares?.raw ?? null,
    sell_count: act.sellInfoCount?.raw ?? null,
    sell_shares: act.sellInfoShares?.raw ?? null,
    net_shares: act.netInfoShares?.raw ?? null,
    net_pct_shares: netPct != null ? round4(netPct * 100) : null,
    total_insider_shares: act.totalInsiderShares?.raw ?? null,
  } : null;

  const txField: unknown = result.insiderTransactions?.transactions;
  const rawTx: any[] = Array.isArray(txField) ? txField : []; // 이상 응답(객체·문자열)이면 빈 목록
  const transactions: InsiderTransaction[] = rawTx
    .map((t) => ({
      filer_name: t.filerName ?? null,
      relation: t.filerRelation ?? null,
      text: t.transactionText ?? null,
      shares: t.shares?.raw ?? null,
      value: t.value?.raw ?? null,
      date: t.startDate?.raw ?? null,
      kind: classifyInsiderText(t.transactionText),
    }))
    .sort((a, b) => (b.date ?? 0) - (a.date ?? 0))
    .slice(0, 5);

  return { activity, transactions };
}

/**
 * 내부자 매매 조회 (crumb 인증 — fetchShortInterest 패턴). 401/403 시 재발급 후 1회 재시도.
 * 실패 시 throw — getInsiderData 의 try/catch 가 error 로 격리한다.
 */
export async function fetchInsider(ticker: string, retry = true): Promise<InsiderData> {
  const { cookie, crumb } = await getYahooAuth();
  const url = `${YAHOO_INSIDER_URL(ticker)}&crumb=${encodeURIComponent(crumb)}`;
  const res = await fetch(url, {
    headers: { "User-Agent": BROWSER_UA, Cookie: cookie },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    if (retry && (res.status === 401 || res.status === 403)) {
      yahooAuth = null;
      return fetchInsider(ticker, false);
    }
    // ETF·외국 종목 등 내부자 모듈이 없는 종목은 404 — 장애가 아니라 "공시 없음"
    if (res.status === 404) return { activity: null, transactions: [] };
    throw new Error(`Yahoo quoteSummary 응답 ${res.status}`);
  }
  return parseInsider(await res.json());
}

export interface ChartData { meta: Record<string, any>; points: Point[]; }

function round4(v: number): number { return Math.round(v * 1e4) / 1e4; }

async function fetchChartRaw(
  ticker: string, range: string, interval: string, prepost: boolean,
): Promise<ChartData> {
  const url = `${YAHOO_URL(ticker)}?range=${range}&interval=${interval}&includePrePost=${prepost}`;
  const result = (await getJson(url)).chart.result[0];
  const quote = result.indicators.quote[0];
  const ts: number[] = result.timestamp ?? [];
  const closes: (number | null)[] = quote.close ?? [];
  const opens: (number | null)[] = quote.open ?? [];
  const highs: (number | null)[] = quote.high ?? [];
  const lows: (number | null)[] = quote.low ?? [];
  const vols: (number | null)[] = quote.volume ?? [];
  const points: Point[] = [];
  for (let i = 0; i < closes.length; i++) {
    const c = closes[i];
    if (c == null) continue;
    points.push({
      t: ts[i],
      o: round4(opens[i] ?? c),
      h: round4(highs[i] ?? c),
      l: round4(lows[i] ?? c),
      c: round4(c),
      v: vols[i] ?? null,
    });
  }
  return { meta: result.meta, points };
}

function aggregateYearly(monthly: Point[]): Point[] {
  const out: Point[] = [];
  let cur: Point | null = null;
  let curYear = -1;
  for (const p of monthly) {
    const yr = new Date(p.t * 1000).getUTCFullYear();
    if (!cur || yr !== curYear) {
      if (cur) out.push(cur);
      curYear = yr;
      cur = { ...p };
    } else {
      cur.h = Math.max(cur.h, p.h);
      cur.l = Math.min(cur.l, p.l);
      cur.c = p.c;
      cur.v = cur.v == null && p.v == null ? null : (cur.v ?? 0) + (p.v ?? 0);
    }
  }
  if (cur) out.push(cur);
  return out;
}

export async function fetchChart(ticker: string, rng: string): Promise<ChartData> {
  const spec = RANGE_SPEC[rng];
  const chart = await fetchChartRaw(ticker, spec.range, spec.interval, rng === "min");
  return rng === "year" ? { meta: chart.meta, points: aggregateYearly(chart.points) } : chart;
}

export function fetchDailyChart(ticker: string): Promise<ChartData> {
  return fetchChartRaw(ticker, "1y", "1d", false);
}

export interface RedditPost { title: string; url: string | null; subreddit: string | null; ts: number | null; }

/** latest: 종목과 무관하게 지금까지 모은 가장 최근 글의 작성 시각(epoch sec). 옛 RPC 는 주지 않는다 → null */
export async function fetchRedditPosts(ticker: string, limit = 15): Promise<{ posts: RedditPost[]; latest: number | null }> {
  if (!REDDIT_RPC_URL) {
    throw new Error("REDDIT_RPC_URL 이 설정되지 않음 (raddit-reddit 서비스 미구성)");
  }
  // 크립토 티커("BTC-USD")는 검색어로는 원심볼("BTC")이 매칭이 더 잘 됨
  const searchTicker = ticker.replace(/-USD$/, "");
  const url = `${REDDIT_RPC_URL}/rpc/reddit-posts?ticker=${encodeURIComponent(searchTicker)}&limit=${limit}`;
  const headers: Record<string, string> = {};
  if (REDDIT_RPC_KEY) headers["X-RPC-Key"] = REDDIT_RPC_KEY;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    throw new Error(`Reddit RPC 응답 ${res.status} (raddit-reddit)`);
  }
  const data = (await res.json()) as { posts?: RedditPost[]; latest_post_ts?: number | null };
  return { posts: data.posts ?? [], latest: data.latest_post_ts ?? null };
}

export interface NewsItem {
  title?: string;
  publisher?: string;
  url?: string;
  ts?: number;
  relatedTickers?: string[];
}

export async function fetchNews(ticker: string, count = 25): Promise<NewsItem[]> {
  const data = await getJson(NEWS_SEARCH_URL(ticker.replace(/-USD$/, ""), count));
  return (data.news ?? []).map((n: any) => ({
    title: n.title,
    publisher: n.publisher,
    url: n.link,
    ts: n.providerPublishTime,
    relatedTickers: n.relatedTickers,
  }));
}

export interface StocktwitsMessage {
  body: string;
  username: string;
  ts: number | null;       // created_at → unix sec
  sentiment: "Bullish" | "Bearish" | null;
}

export interface StocktwitsSentiment {
  messages: StocktwitsMessage[];
  bullish_pct: number | null; // 태그된 메시지 한정; 태그 0건이면 null
  tagged: number;
  total: number;
}

/**
 * StockTwits 공개 심벌 스트림에서 최신 메시지 + Bullish/Bearish 여론 집계.
 * 404/빈 스트림은 null (정상 종목도 메시지가 없을 수 있음).
 * 네트워크·파싱·그 외 HTTP 오류는 throw — getPosts 의 allSettled 로 레딧/뉴스와 격리됨.
 */
export async function fetchStocktwitsSentiment(ticker: string): Promise<StocktwitsSentiment | null> {
  const res = await fetch(STOCKTWITS_URL(ticker), {
    headers: { "User-Agent": BROWSER_UA },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`StockTwits 응답 ${res.status} (api.stocktwits.com)`);
  const data = await res.json() as { messages?: any[] };
  const raw = data.messages;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  let bullish = 0;
  let tagged = 0;
  const messages: StocktwitsMessage[] = raw.map((m) => {
    const basic = m?.entities?.sentiment?.basic;
    const sentiment: "Bullish" | "Bearish" | null =
      basic === "Bullish" ? "Bullish" : basic === "Bearish" ? "Bearish" : null;
    if (sentiment) {
      tagged++;
      if (sentiment === "Bullish") bullish++;
    }
    const ms = m?.created_at ? Date.parse(m.created_at) : NaN;
    return {
      body: m?.body ?? "",
      username: m?.user?.username ?? "",
      ts: Number.isFinite(ms) ? Math.floor(ms / 1000) : null,
      sentiment,
    };
  });
  return {
    messages: messages.slice(0, 8),
    bullish_pct: tagged > 0 ? round4((bullish / tagged) * 100) : null,
    tagged,
    total: raw.length,
  };
}

export interface SymbolItem { ticker: string; name: string | null; exchange: string | null; }

export async function searchSymbols(query: string): Promise<SymbolItem[]> {
  const data = await getJson(SYMBOL_SEARCH_URL(query));
  return (data.quotes ?? [])
    .filter((q: any) => q.symbol && ["EQUITY", "ETF"].includes(q.quoteType))
    .map((q: any) => ({
      ticker: q.symbol,
      name: q.shortname ?? q.longname ?? null,
      exchange: q.exchDisp ?? null,
    }));
}

// ── SEC EDGAR (공시·재무제표·현금흐름) ──
// 공식 무료 US-gov API. 식별 가능한 User-Agent 가이드라인 준수 (정책상 필수).
// EDGAR 장애는 다른 패널에 영향을 주지 않는다 — services.getFundamentals 에서 격리.
// SEC 는 실제 연락처(메일)가 든 User-Agent 를 요구한다 — 메일 없는 UA 는 403 이다(12-07 실측).
// 연락처는 서버 env SEC_USER_AGENT 로 넣는다(예: "raddit you@yourdomain.com"). 저장소에 개인 메일을
// 두지 않기 위해서다. 비어 있으면 예전 자리표시자로 동작하되 한 번 경고한다(감사 C-3).
const SEC_UA_FALLBACK = "raddit research admin@example.com";
const SEC_UA = process.env.SEC_USER_AGENT?.trim() || SEC_UA_FALLBACK;
let secUaWarned = false;
const secGet = (url: string) => {
  if (SEC_UA === SEC_UA_FALLBACK && !secUaWarned) {
    secUaWarned = true;
    console.warn("[sec] SEC_USER_AGENT 가 없어 자리표시자 연락처로 요청합니다. 서버 env 에 실제 연락처를 넣으세요.");
  }
  return getJson(url, { headers: { "User-Agent": SEC_UA } });
};

const TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const submissionsUrl = (cik10: string) => `https://data.sec.gov/submissions/CIK${cik10}.json`;
const companyFactsUrl = (cik10: string) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik10}.json`;

// company_tickers.json 캐시 — 모듈 수준, 6h TTL (티커→CIK 매핑은 거의 안 바뀜)
let tickersCache: { at: number; map: Map<string, string> } | null = null;
const TICKERS_TTL_MS = 6 * 3600_000;

async function getTickerMap(): Promise<Map<string, string>> {
  if (tickersCache && Date.now() - tickersCache.at < TICKERS_TTL_MS) return tickersCache.map;
  const data = await secGet(TICKERS_URL);
  const map = new Map<string, string>();
  for (const k of Object.keys(data || {})) {
    const row = data[k];
    if (row && row.ticker && row.cik_str != null) {
      map.set(String(row.ticker).toUpperCase(), String(row.cik_str).padStart(10, "0"));
    }
  }
  tickersCache = { at: Date.now(), map };
  return map;
}

/** 티커 → 10자리 CIK 문자열(0 채움). EDGAR 미등록(OTC/소형주)이면 null.
 *  네트워크 오류는 throw (상위 getFundamentals 가 잡아 격리). */
export async function tickerToCik(ticker: string): Promise<string | null> {
  const map = await getTickerMap();
  return map.get(ticker.toUpperCase()) ?? null;
}

export interface SecFiling {
  form: string; date: string; docDesc: string | null; url: string;
  /** 8-K 항목 번호 ("2.02,9.01"). 다른 양식은 빈 값 */
  items?: string;
}
export interface SecFinancials {
  // 이름은 응답 호환을 위해 그대로 두지만 **TTM 이 아니다**(감사 B-4). 직전 회계연도(FY) 값이
  // 우선이고, 연간 값이 없으면 최근 보고 기간 값이다. 실제 기간은 periods 에 있다.
  revenues_ttm: number | null;
  net_income_ttm: number | null;
  total_assets: number | null;
  eps: number | null;
  cash: number | null;            // 현금 + 단기투자
  operating_cf_ttm: number | null;
  as_of: string | null;           // 가장 최근 fact 기준일 (YYYY-MM-DD)
  /** 기간 라벨 — "연간 · 2025-12 결산" 또는 "3개월 · ~2026-09". 값이 없으면 null. */
  periods: { revenues: string | null; net_income: string | null; operating_cf: string | null };
}
export interface Fundamentals {
  cik: string | null;
  filings: SecFiling[];           // 관련 form(8-K/10-Q/10-K/S-1/SC13) 최근 8건
  financials: SecFinancials | null;
}

// 레딧 워치보드 관심 공시 — 내부자 거래(Form 4) 등 노이즈 제거
const RELEVANT_FORMS = ["8-K", "10-K", "10-Q", "S-1", "SC 13D", "SC 13G"];
const isRelevantForm = (form: string) =>
  RELEVANT_FORMS.some(b => form === b || form.startsWith(b + "/"));

/** us-gaap fact 에서 최근값 추출. preferAnnual=true 면 FY(연간) 우선(TTM 근사),
 *  FY 가 없으면 최근 end 기준. 값/단위가 없으면 null. */
interface FactPick { end: string; val: number; start: string | null; annual: boolean }

function latestFact(
  cf: any, tag: string, unit: string, preferAnnual = false,
): FactPick | null {
  const arr = cf?.facts?.["us-gaap"]?.[tag]?.units?.[unit];
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const num = arr.filter((f: any) => typeof f?.val === "number");
  if (num.length === 0) return null;
  const byEndDesc = (a: any, b: any) =>
    a.end < b.end ? 1 : a.end > b.end ? -1 : (b.start ?? "").localeCompare(a.start ?? "");
  if (preferAnnual) {
    const fy = num.filter((f: any) => f.fp === "FY").sort(byEndDesc);
    if (fy.length) return { end: fy[0].end, val: fy[0].val, start: fy[0].start ?? null, annual: true };
  }
  const top = num.slice().sort(byEndDesc)[0];
  return { end: top.end, val: top.val, start: top.start ?? null, annual: top.fp === "FY" };
}

/** 사실 하나의 기간 라벨. 연간이면 결산월, 아니면 start~end 개월 수. */
function periodLabel(f: FactPick | null): string | null {
  if (!f) return null;
  const ym = f.end.slice(0, 7);
  if (f.annual) return `연간 · ${ym} 결산`;
  if (f.start) {
    // 일수로 센다 — 52·53주 회계(06-28~09-26 등)는 달 경계와 안 맞아 월 차이로 세면 4개월이 된다
    const days = (Date.parse(`${f.end}T00:00:00Z`) - Date.parse(`${f.start}T00:00:00Z`)) / 86_400_000 + 1;
    const months = Math.round(days / 30.4375);
    if (months > 0) return `${months}개월 · ~${ym}`;
  }
  return `~${ym}`;
}

/** 여러 후보 태그 중 가장 최근 end 의 fact 선택 — 'Revenues' 가 과거에만
 *  보고된 발행사(Apple 등)에서 fallback 태그의 최신값이 이기게 한다. */
function latestAmong(
  cf: any, tags: string[], unit: string, preferAnnual = false,
): FactPick | null {
  let best: FactPick | null = null;
  for (const tag of tags) {
    const f = latestFact(cf, tag, unit, preferAnnual);
    if (f && (!best || f.end > best.end)) best = f;
  }
  return best;
}

/** companyfacts(XBRL) → 재무 하이라이트. 사실이 하나도 없으면 null. 순수 함수 — 테스트용으로 분리. */
export function financialsFromFacts(cf: any): SecFinancials | null {
  // 매출/순이익: 동일 의미의 여러 us-gaap 태그 중 가장 최근 end 채택.
  //   'Revenues' 는 Apple 등에서 과거에만 보고 — fallback 태그의 최신값이 우선.
  const rev = latestAmong(cf,
    ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax"], "USD", true);
  const ni = latestAmong(cf,
    ["NetIncomeLoss", "ProfitLoss"], "USD", true);
  const assets = latestFact(cf, "Assets", "USD", false);
  const eps = latestFact(cf, "EarningsPerShareBasic", "USD/shares", true);
  const cashF = latestFact(cf, "CashAndCashEquivalentsAtCarryingValue", "USD", false);
  const stiF = latestFact(cf, "ShortTermInvestments", "USD", false);
  const ocf = latestFact(cf, "NetCashProvidedByUsedInOperatingActivities", "USD", true);

  if (rev || ni || assets || eps || cashF || ocf) {
    const cashVal = (cashF?.val ?? 0) + (stiF?.val ?? 0);
    const ends = [rev, ni, assets, eps, cashF, stiF, ocf]
      .map(f => f?.end ?? "").filter(Boolean).sort();
    return {
      revenues_ttm: rev?.val ?? null,
      net_income_ttm: ni?.val ?? null,
      total_assets: assets?.val ?? null,
      eps: eps?.val ?? null,
      cash: (cashF?.val != null || stiF?.val != null) ? cashVal : null,
      operating_cf_ttm: ocf?.val ?? null,
      as_of: ends.length ? ends[ends.length - 1] : null,
      periods: { revenues: periodLabel(rev), net_income: periodLabel(ni), operating_cf: periodLabel(ocf) },
    };
  }
  return null;
}

/** submissions 응답의 최근 공시 중 want 를 통과한 것 최대 8건. 순수 함수. */
export function filingsFromSubmissions(sub: any, cik: string, want: (form: string) => boolean): SecFiling[] {
  const filings: SecFiling[] = [];
  const r = sub?.filings?.recent;
  if (!r || !Array.isArray(r.form)) return filings;
  const cikInt = String(parseInt(cik, 10));
  for (let i = 0; i < r.form.length && filings.length < 8; i++) {
    const form = String(r.form[i] ?? "");
    if (!want(form)) continue;
    const accession = r.accessionNumber?.[i];
    const pdoc = r.primaryDocument?.[i];
    if (!accession || !pdoc) continue;
    filings.push({
      form,
      date: r.filingDate?.[i] ? String(r.filingDate[i]) : "",
      docDesc: r.primaryDocDescription?.[i] ? String(r.primaryDocDescription[i]) : null,
      url: `https://www.sec.gov/Archives/edgar/data/${cikInt}/${String(accession).replace(/-/g, "")}/${pdoc}`,
      ...(r.items?.[i] ? { items: String(r.items[i]) } : {}),
    });
  }
  return filings;
}

/** 서버에 실제 SEC 연락처가 설정돼 있는지. 없으면 새 기능은 SEC 에 요청하지 않는다(자리표시자로 부르지 않는다). */
export const secContactSet = (): boolean => SEC_UA !== SEC_UA_FALLBACK;

/** 최근 공시만 — 재무(companyfacts, 수 MB)는 받지 않는다. 미등록 종목이면 빈 목록. */
export async function fetchRecentFilings(ticker: string, want: (form: string) => boolean): Promise<SecFiling[]> {
  const cik = await tickerToCik(ticker);
  return cik ? filingsFromSubmissions(await secGet(submissionsUrl(cik)), cik, want) : [];
}

/**
 * SEC EDGAR 펀더멘털 조회 — 최근 관련 공시 + 재무 하이라이트(XBRL).
 * CIK 미등록(OTC/소형주)이면 {cik:null,...} 반환. 네트워크 오류는 throw.
 * submissions/companyfacts 각각 독립 try/catch — 한쪽 실패해도 다른쪽은 채운다.
 */
export async function fetchFundamentals(ticker: string): Promise<Fundamentals | null> {
  const cik = await tickerToCik(ticker);
  if (!cik) return { cik: null, filings: [], financials: null };

  // 1) 공시 — 관련 form 최근 8건
  let filings: SecFiling[] = [];
  try {
    filings = filingsFromSubmissions(await secGet(submissionsUrl(cik)), cik, isRelevantForm);
  } catch {
    // submissions 실패 — 공시 빈 목록. 재무는 계속 시도.
  }

  // 2) 재무 — companyfacts XBRL 최근값 (us-gaap)
  let financials: SecFinancials | null = null;
  try {
    financials = financialsFromFacts(await secGet(companyFactsUrl(cik)));
  } catch {
    // companyfacts 실패 — 재무 null
  }

  return { cik, filings, financials };
}
