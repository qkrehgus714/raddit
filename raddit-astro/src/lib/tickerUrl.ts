/** 종목별 주소 — /?t=TSLA 로 열면 바로 그 종목 상세가 뜬다. */
export const TICKER_PARAM = "t";
/** 서버 respond.ts 의 TICKER_RE 와 같은 규칙 */
const RE = /^[A-Z0-9.\-]{1,12}$/;

export function tickerFromUrl(href: string): string | null {
  const v = (new URL(href).searchParams.get(TICKER_PARAM) ?? "").trim().replace(/^\$/, "").toUpperCase();
  return RE.test(v) ? v : null;
}

/** 다른 매개변수(lang, utm 등)와 해시는 그대로 두고 종목만 넣거나 뺀다 */
export function urlWithTicker(href: string, ticker: string | null): string {
  const u = new URL(href);
  if (ticker) u.searchParams.set(TICKER_PARAM, ticker);
  else u.searchParams.delete(TICKER_PARAM);
  return u.pathname + u.search + u.hash;
}
