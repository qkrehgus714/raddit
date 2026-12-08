/**
 * /api/data 파라미터 허용 목록 (감사 B-1).
 *
 * 캐시 키가 market·filter·max_price·min_mentions 조합이라, 아무 값이나 받으면 값마다 새 키가
 * 생겨 ApeWisdom 9페이지 + Yahoo 시세 배치를 처음부터 다시 부른다 — 쿼리스트링만 바꿔
 * 업스트림 호출을 마음대로 늘릴 수 있었다. 화면이 실제로 보내는 값만 받는다.
 * 화면 선택지를 늘리면 여기도 같이 늘린다(Dashboard.tsx 의 FILTER_NAMES·가격 select).
 */
export const DATA_FILTERS = {
  stocks: new Set(["all-stocks", "wallstreetbets", "pennystocks", "stocks", "investing", "shortsqueeze"]),
  crypto: new Set(["all-crypto", "CryptoCurrency", "Bitcoin", "CryptoMoonShots", "ethtrader"]),
} as const;
export const DATA_MAX_PRICES = new Set([0, 0.01, 1, 5]);
export const DATA_MIN_MENTIONS = new Set([1, 2]);

export type DataParams =
  | { ok: true; market: "stocks" | "crypto"; filter: string; maxPrice: number; minMentions: number }
  | { ok: false; error: string };

export function parseDataParams(sp: URLSearchParams): DataParams {
  const market = sp.get("market") === "crypto" ? "crypto" : "stocks";
  const filter = sp.get("filter") ?? (market === "crypto" ? "all-crypto" : "all-stocks");
  if (!DATA_FILTERS[market].has(filter)) return { ok: false, error: "지원하지 않는 필터입니다." };
  const maxPrice = Number(sp.get("max_price") ?? "5");
  const minMentions = Number(sp.get("min_mentions") ?? "2");
  if (!DATA_MAX_PRICES.has(maxPrice) || !DATA_MIN_MENTIONS.has(minMentions)) {
    return { ok: false, error: "숫자 파라미터가 잘못됐습니다." };
  }
  return { ok: true, market, filter, maxPrice, minMentions };
}
