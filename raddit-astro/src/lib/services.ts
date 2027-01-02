/**
 * 서비스 레이어 — 라우트 핸들러가 호출하는 비즈니스 로직 + 인메모리 캐시.
 */
import { TtlCache } from "./cache";
import { analyze, computeOverlays } from "./indicators";
import type { Point, Analysis, OverlayRow } from "./indicators";
import * as up from "./upstream";
import { resolveMentions, type MentionSourceInfo } from "./mentionSource";
import { postsHealth, type PostsHealth } from "./postsHealth";
import { kstDateTime, kstTime } from "./tz";


// 파이썬 버전과 동일한 TTL (밀리초). 두 번째 인자는 stale 허용 구간.
const dataCache = new TtlCache<DataPayload>(120_000, 240_000);
const detailCache = new TtlCache<DetailPayload>(300_000, 300_000);
const dailyCache = new TtlCache<up.ChartData>(600_000, 600_000);
const postsCache = new TtlCache<PostsPayload>(600_000, 300_000);
const searchCache = new TtlCache<SearchPayload>(600_000, 600_000);
const fundamentalsCache = new TtlCache<FundamentalsPayload>(600_000, 600_000);
// StockTwits 공개 엔드포인트가 Cloudflare JS 챌린지(403) 로 서버사이드 차단 —
// 소스 결정(#40/#56) 전까지 dormant. STOCKTWITS_ENABLED=1 시에만 호출·노출.
const ST_ENABLED = process.env.STOCKTWITS_ENABLED === "1";

// 파이썬 서버는 PC 로컬 시간(KST)을 썼다 — 클라우드에선 UTC라 명시적으로 서울 시간 포맷.
// 포맷터는 tz 에서 한 번만 만든다(#172).

export interface DataPayload {
  generated_at: string;
  filter: string;
  max_price: number;
  scanned: number;
  /** 이 목록의 언급 수가 어느 출처 값인지 */
  source: MentionSourceInfo;
  items: up.MentionItem[];
}

export async function getData(
  filterName: string, maxPrice: number, minMentions: number, market: "stocks" | "crypto" = "stocks",
): Promise<DataPayload> {
  const key = `${market}|${filterName}|${maxPrice}|${minMentions}`;
  return dataCache.getOrCompute(key, async () => {
    const { items: mentions, source } = await resolveMentions(filterName, market);
    const all = mentions.filter(it => it.mentions >= minMentions);
    // 전수 batch 가격조회 (상위 N slice 제거 — 페니주식이 멘션 하위권에 묻혀 누락되는 문제 방지)
    await up.attachQuotesBatch(all);
    // Yahoo 대량 실패(429 등) 시 빈 결과가 캐시를 덮어쓰는 것을 방지 — 누락률이 비정상적으로
    // 높으면 throw하여 TtlCache의 stale-if-error가 직전 정상 스냅샷을 서빙하게 함
    if (all.length > 10) {
      const withQuote = all.filter(it => it.quote && it.quote.price != null).length;
      if (withQuote / all.length < 0.3) {
        throw new Error(`시세 조회 대량 실패 (quote ${withQuote}/${all.length}) — Yahoo 레이트리밋 의심`);
      }
    }
    // 크립토는 EQUITY 타입 체크(레버리지 ETF 노이즈 제외용) 개념이 없음 — 가격 상한은 동일하게 적용
    const items = market === "crypto"
      ? all.filter(it => {
        if (!it.quote || it.quote.price == null) return false;
        if (maxPrice > 0 && it.quote.price >= maxPrice) return false;
        return true;
      })
      : all.filter(it => {
        if (!it.quote || it.quote.price == null) return false;
        if (maxPrice > 0) {
          if (it.quote.price >= maxPrice) return false;
          // 페니모드: 실제 주식(EQUITY)만 — 레버리지 ETF(SOXS·MSOS 등) 노이즈 제외
          if (it.quote.type && it.quote.type !== "EQUITY") return false;
        }
        return true;
      });
    if (market === "stocks") {
      // 표시 대상(필터 후)에만 호가잔량 비율 부착 — 배치(v7/quote+crumb), 크립토엔 없는 개념
      await up.attachBidAskBatch(items);
    }
    // 테마 필터용 — 큐레이션된 티커 매핑 기반, 네트워크 호출 없음 (up.attachThemes 참고). 주식/크립토 공통.
    up.attachThemes(items);
    return {
      generated_at: kstDateTime(),
      filter: filterName,
      max_price: maxPrice,
      scanned: all.length,
      source,
      items,
    };
  });
}

/** 분석 지표 계산용 1년 일봉 (티커당 10분 캐시). */
export function getDaily(ticker: string): Promise<up.ChartData> {
  return dailyCache.getOrCompute(ticker, () => up.fetchDailyChart(ticker));
}

export interface SparkPayload { ticker: string; points: { t: number; o: number; h: number; l: number; c: number; v: number | null }[]; }

/** 스크리너 미니 차트용 — getDaily(10분 캐시) 재사용. 캔들+다이버전스 마커를 위해 OHLC 내림. */
export async function getDailySpark(ticker: string): Promise<SparkPayload> {
  const daily = await getDaily(ticker);
  return { ticker, points: (daily.points ?? []).map((p) => ({ t: p.t, o: p.o ?? p.c, h: p.h ?? p.c, l: p.l ?? p.c, c: p.c, v: p.v ?? null })) };
}

export interface DetailPayload {
  ticker: string;
  range: string;
  name: string | null;
  currency: string | null;
  exchange: string | null;
  timezone: string | null;
  price: number | null;
  prev_close: number | null;
  regular_start: number | null;
  regular_end: number | null;
  points: Point[];
  overlays: OverlayRow[] | null;
  analysis: Analysis;
  bid_size: number | null;
  ask_size: number | null;
  buy_ratio_pct: number | null;
  generated_at: string;
}

export function detailTtlSec(rng: string): number {
  // 분 탭은 준실시간(60초 자동 갱신에 맞춤), 주·월·년은 봉이 느리게 바뀌므로 길게
  return rng === "min" ? 60 : rng === "day" ? 300 : 600;
}

export async function getDetail(ticker: string, rng: string): Promise<DetailPayload> {
  return detailCache.getOrCompute(`${ticker}|${rng}`, async () => {
    const [chart, daily, bidAsk] = await Promise.all([
      up.fetchChart(ticker, rng), getDaily(ticker), up.fetchBidAsk(ticker),
    ]);
    const meta = chart.meta;
    const regular = meta.currentTradingPeriod?.regular ?? {};
    return {
      ticker,
      range: rng,
      name: meta.shortName ?? meta.longName ?? null,
      currency: meta.currency ?? null,
      exchange: meta.exchangeName ?? null,
      timezone: meta.exchangeTimezoneName ?? null,
      price: meta.regularMarketPrice ?? null,
      prev_close: meta.chartPreviousClose ?? meta.previousClose ?? null,
      regular_start: regular.start ?? null,
      regular_end: regular.end ?? null,
      points: chart.points,
      // 20·50일 이평선+볼린저 오버레이 — 일봉 탭에서만 의미가 있음 (주·월·년은 간격 불일치)
      overlays: rng === "day" ? computeOverlays(daily.points) : null,
      analysis: analyze(daily.points, daily.meta),
      bid_size: bidAsk?.bid_size ?? null,
      ask_size: bidAsk?.ask_size ?? null,
      buy_ratio_pct: bidAsk?.buy_ratio_pct ?? null,
      generated_at: kstTime(),
    };
  }, { ttlMs: detailTtlSec(rng) * 1000 });
}

export interface PostsPayload {
  ticker: string;
  reddit: up.RedditPost[];
  /** 레딧 글 수집이 언제까지 됐는지 — 못 받아왔으면 null */
  reddit_health: PostsHealth | null;
  news: up.NewsItem[];
  reddit_error: string | null;
  news_error: string | null;
  stocktwits: up.StocktwitsSentiment | null;
  st_error: string | null;
  st_enabled: boolean;
  generated_at: string;
}

const reason = (r: PromiseRejectedResult): string =>
  r.reason instanceof Error ? r.reason.message : String(r.reason);

const NEWS_MAX = 8;
const NEWS_MAX_AGE_SEC = 90 * 86400; // 최근 3개월 이내 기사만
const NEWS_RELAX_MIN = 3;            // 주 종목 필터 결과가 이보다 적으면 완화

/**
 * 회사명을 제목 매칭용 정규식으로. 법인 접미사(Inc., Corp. 등)를 떼어내
 * "GameStop Corp." 같은 풀네임이 제목의 "GameStop"과 매칭되게 한다.
 */
function companyNamePattern(name: string | null): RegExp | null {
  if (!name) return null;
  const core = name
    .replace(/[,.]/g, " ")
    .replace(/\b(incorporated|corporation|company|limited|holdings?|inc|corp|ltd|llc|plc|co)\b/gi, " ")
    .replace(/\s+/g, " ").trim();
  if (core.length < 3) return null; // 너무 짧으면 오매칭 위험 — 이름 매칭 포기
  return new RegExp(`\\b${core.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
}

/**
 * 무관한 종목 기사 혼입 방지 (#5) + 최근 3개월 제한.
 * 1차: 주 종목(relatedTickers[0]) 기사 또는 제목에 회사명이 있는 기사.
 * 2차: 1차가 NEWS_RELAX_MIN 미만이면 티커가 언급이라도 된 기사로 완화.
 * 메타데이터가 아예 없으면 필터를 포기하고 원본을 보여준다 (빈 목록보다 낫다).
 */
function filterNews(items: up.NewsItem[], ticker: string, name: string | null): up.NewsItem[] {
  const cutoff = Date.now() / 1000 - NEWS_MAX_AGE_SEC;
  const fresh = items.filter(n => n.ts != null && n.ts >= cutoff);
  const nameRe = companyNamePattern(name);
  let picked = fresh.filter(n =>
    n.relatedTickers?.[0] === ticker || (nameRe != null && nameRe.test(n.title ?? "")));
  if (picked.length < NEWS_RELAX_MIN) {
    const relaxed = fresh.filter(n => !picked.includes(n) && n.relatedTickers?.includes(ticker));
    picked = [...picked, ...relaxed];
  }
  if (picked.length === 0) picked = fresh;
  return picked.slice(0, NEWS_MAX).map(({ relatedTickers: _unused, ...rest }) => rest);
}

/** 레딧 게시물 + 뉴스를 병렬로 수집. 한쪽이 실패해도 나머지는 반환. */
export async function getPosts(ticker: string): Promise<PostsPayload> {
  return postsCache.getOrCompute(ticker, async () => {
    const [reddit, news, daily, st] = await Promise.allSettled([
      up.fetchRedditPosts(ticker),
      up.fetchNews(ticker),
      getDaily(ticker), // 회사명 확보용 — 상세 모달의 일봉 캐시와 공유되어 대부분 무비용
      ST_ENABLED ? up.fetchStocktwitsSentiment(ticker) : Promise.resolve(null),
    ]);
    const name = daily.status === "fulfilled"
      ? ((daily.value.meta.shortName ?? daily.value.meta.longName ?? null) as string | null)
      : null;
    return {
      ticker,
      reddit: reddit.status === "fulfilled" ? reddit.value.posts : [],
      reddit_health: reddit.status === "fulfilled" ? postsHealth(reddit.value.latest) : null,
      news: news.status === "fulfilled" ? filterNews(news.value, ticker, name) : [],
      reddit_error: reddit.status === "rejected" ? reason(reddit) : null,
      news_error: news.status === "rejected" ? reason(news) : null,
      stocktwits: ST_ENABLED && st.status === "fulfilled" ? st.value : null,
      st_error: ST_ENABLED && st.status === "rejected" ? reason(st) : null,
      st_enabled: ST_ENABLED,
      generated_at: kstTime(),
    };
  }, {
    // 일부 실패한 응답은 짧게만 캐시 — 곧 재시도할 수 있게
    // (st_error 는 분리 — StockTwits 실패가 레딧/뉴스 캐시를 단축시키지 않게)
    ttlFor: v => (v.reddit_error || v.news_error ? 60_000 : 600_000),
  });
}

export interface FundamentalsPayload {
  ticker: string;
  data: up.Fundamentals | null;
  error: string | null;
  generated_at: string;
}

/** SEC EDGAR 펀더멘털(공시·재무) — getPosts 와 동일하게 독립 캐시·장애 격리.
 *  EDGAR 장애는 error 에만 담기고 다른 패널에 영향을 주지 않는다. */
export async function getFundamentals(ticker: string): Promise<FundamentalsPayload> {
  return fundamentalsCache.getOrCompute(ticker, async () => {
    try {
      return { ticker, data: await up.fetchFundamentals(ticker), error: null, generated_at: kstTime() };
    } catch (e: any) {
      return { ticker, data: null, error: e?.message ?? String(e), generated_at: kstTime() };
    }
  }, {
    // EDGAR 일시 장애 응답은 짧게 캐시해 곧 재시도
    ttlFor: v => v.error ? 60_000 : 600_000,
  });
}

export interface SearchPayload { query: string; items: up.SymbolItem[]; }

export async function getSearch(query: string): Promise<SearchPayload> {
  return searchCache.getOrCompute(query.toLowerCase(), async () => ({
    query,
    items: await up.searchSymbols(query),
  }));
}

// ── 공매도 현황 (#76) ──

const shortCache = new TtlCache<ShortPayload>(12 * 3600_000, 3600_000);

// FINRA 전 종목 맵 — getShortData 와 신호(signals.ts)가 공유하는 모듈 레벨 캐시.
// 하루 1회 갱신이면 충분(전일 파일). 실패는 null 캐시 후 60초 뒤 재시도.
let finraCache: { at: number; data: up.FinraShortVolume | null } | null = null;
let finraInflight: Promise<up.FinraShortVolume | null> | null = null;
const FINRA_TTL_OK_MS = 24 * 3600_000;
const FINRA_TTL_STALE_MS = 3600_000;
const FINRA_TTL_ERR_MS = 60_000;

/** 캐시 유효기간 — 최신 후보 파일이면 24h, 옛 파일이면(당일분 게시 전 로드) 1h 뒤 재확인. */
function finraTtlMs(): number {
  if (!finraCache?.data) return FINRA_TTL_ERR_MS;
  return finraCache.data.date === up.finraDateCandidates()[0] ? FINRA_TTL_OK_MS : FINRA_TTL_STALE_MS;
}

export async function getFinraShortMap(): Promise<up.FinraShortVolume | null> {
  if (finraCache && Date.now() - finraCache.at < finraTtlMs()) return finraCache.data;
  if (!finraInflight) {
    finraInflight = up.fetchFinraShortVolume()
      .catch(() => null) // 장애도 null — 호출부는 결손 처리, 60초 뒤 재시도
      .then(data => { finraCache = { at: Date.now(), data }; return data; })
      .finally(() => { finraInflight = null; });
  }
  return finraInflight;
}

/** 캐시된 FINRA 맵 동기 조회 — 로드를 트리거하지 않는다 (무비용 lookup용). */
export function peekFinraShortMap(): up.FinraShortVolume | null {
  return finraCache?.data ?? null;
}

export interface ShortPayload {
  ticker: string;
  interest: up.ShortInterest | null;                      // v1 — Yahoo, 격주
  daily: { date: string; short_vol_pct: number } | null;  // v2 — FINRA, 전일
  error: string | null;                                   // 두 소스 모두 실패 시에만
  generated_at: string;
}

/** 공매도 잔고 + 일별 비중 — 한쪽 실패해도 나머지는 표시 (getFundamentals 식 격리). */
export async function getShortData(ticker: string): Promise<ShortPayload> {
  return shortCache.getOrCompute(ticker, async () => {
    const [si, finra] = await Promise.allSettled([up.fetchShortInterest(ticker), getFinraShortMap()]);
    const interest = si.status === "fulfilled" ? si.value : null;
    const finraData = finra.status === "fulfilled" ? finra.value : null;
    const row = finraData?.map.get(ticker.toUpperCase());
    const daily = finraData && row ? { date: finraData.date, short_vol_pct: row.short_vol_pct } : null;
    const bothFailed = si.status === "rejected" && finraData == null;
    return {
      ticker,
      interest,
      daily,
      error: bothFailed ? (si.status === "rejected" ? reason(si) : "공매도 데이터 없음") : null,
      generated_at: kstTime(),
    };
  }, {
    // 격주 데이터라 성공은 길게(12h), 실패는 짧게 캐시해 곧 재시도.
    // FINRA 만 실패한 경우(Yahoo 성공 → error 는 null)도 짧게 — 그러지 않으면
    // daily:null 이 12시간 고정된다. 방금 compute 가 getFinraShortMap() 을 거쳤으므로
    // peek 값이 null 이면 이번 결과는 FINRA 결손이다 (종목이 맵에 없는 경우와 구분).
    ttlFor: v => (v.error || peekFinraShortMap() == null ? 60_000 : 12 * 3600_000),
  });
}

// ── 내부자 매매 (#91) ──

const insiderCache = new TtlCache<InsiderPayload>(12 * 3600_000, 3600_000);

export interface InsiderPayload {
  ticker: string;
  activity: up.InsiderActivity | null;
  transactions: up.InsiderTransaction[];
  error: string | null;
  generated_at: string;
}

/**
 * 업스트림 실패 시 대체할 직전 성공값 — 실패를 error payload 로 돌려주는 구조라 TtlCache 의
 * stale-if-error 가 동작하지 않으므로 여기서 직접 붙든다. 키 수는 insiderCache 와 같은 상한.
 */
const insiderLastGood = new Map<string, { payload: InsiderPayload; at: number }>();
const INSIDER_LAST_GOOD_MAX = 300;
const INSIDER_LAST_GOOD_MS = 3 * 86400_000; // 사흘 넘은 값은 버리고 error 를 보인다

/** 내부자 매매 6개월 요약 + 최근 거래 — getFundamentals 식 독립 캐시·장애 격리. */
export async function getInsiderData(ticker: string): Promise<InsiderPayload> {
  let fallback = false; // 이번 compute 가 실패 경로였는지 — 같은 호출의 ttlFor 가 읽는다
  return insiderCache.getOrCompute(ticker, async () => {
    try {
      const { activity, transactions } = await up.fetchInsider(ticker);
      const payload = { ticker, activity, transactions, error: null, generated_at: kstTime() };
      insiderLastGood.delete(ticker);
      insiderLastGood.set(ticker, { payload, at: Date.now() });
      if (insiderLastGood.size > INSIDER_LAST_GOOD_MAX) {
        insiderLastGood.delete(insiderLastGood.keys().next().value!);
      }
      fallback = false;
      return payload;
    } catch (e: any) {
      const prev = insiderLastGood.get(ticker);
      fallback = true;
      // 대체값을 쓰면 insiderCache 에 다시 들어가므로 여기서도 최근 순으로 올려 두 저장소의
      // 밀려나는 순서를 맞춘다 (성공 시각 at 은 그대로 — 사흘 상한은 실제 성공 기준)
      if (prev) { insiderLastGood.delete(ticker); insiderLastGood.set(ticker, prev); }
      if (prev && Date.now() - prev.at < INSIDER_LAST_GOOD_MS) return prev.payload;
      return { ticker, activity: null, transactions: [], error: e?.message ?? String(e), generated_at: kstTime() };
    }
  }, {
    // 데이터 갱신이 잦지 않아 성공은 길게(12h), 실패(대체값 포함)는 짧게 캐시해 곧 재시도
    ttlFor: () => (fallback ? 60_000 : 12 * 3600_000),
  });
}
