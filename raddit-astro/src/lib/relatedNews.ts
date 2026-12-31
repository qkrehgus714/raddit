/**
 * 급증 종목 옆에 붙이는 "관련 소식" 한 줄 고르기. 판정은 전부 순수 함수다.
 *
 * 제목이 있다고 급증의 원인은 아니다. 그래서 화면에서도 "관련 소식"이라고만 하고, 맞는 것이 없으면
 * 비운다. 문장을 지어내지 않는다 — 제목·공시 종류는 출처에 있는 그대로다.
 *
 * 걸러내는 것: 제목에 그 회사가 없는 기사, 여러 종목 나열·시황 기사, 급증 시각과 먼 기사,
 * 그리고 언제나 나오는 투자 의견·매수 권유 제목(화면에 투자 권유 문구를 두지 않는다).
 */
import type { NewsItem, SecFiling } from "./upstream";
import { WORD_TICKERS } from "./wordTickers";

export const RELATED = {
  BEFORE_SEC: 24 * 3600,   // 급증 포착 전 24시간 — 언급 수도 최근 24시간을 센 값이다
  AFTER_SEC: 12 * 3600,    // 포착 뒤 12시간까지 (그 뒤 기사는 급증을 본 뒤에 쓴 것일 때가 많다)
  MAX_TICKERS: 5,          // 기사에 딸린 종목이 이보다 많으면 나열·시황 기사로 본다
} as const;

export interface RelatedNews {
  kind: "news" | "filing";
  /** 뉴스 제목 그대로. 공시는 null — 화면이 form·items 로 만든다 */
  title: string | null;
  url: string;
  source: string;
  /** 뉴스 게시 시각(epoch sec). 공시는 날짜만 알 수 있어 null */
  ts: number | null;
  /** 공시 제출일 YYYY-MM-DD (미국 동부) */
  date: string | null;
  form: string | null;
  /** 8-K 항목 번호 중 뜻을 아는 것 하나 (예: "2.02") */
  item: string | null;
}

/** 화면에 내보내는 상태. pending: 아직 안 봄, error: 출처를 못 읽음 — 둘 다 "없음"과 구분한다 */
export interface RelatedState { status: "found" | "none" | "error" | "pending"; item: RelatedNews | null }

/** 사람들이 부르는 이름이 등록 이름과 다른 회사 */
const ALIASES: Record<string, string[]> = {
  GOOGL: ["Google"], GOOG: ["Google"], SPCX: ["SpaceX"], META: ["Facebook", "Instagram"],
  TSM: ["TSMC"], MSTR: ["MicroStrategy"], AMD: ["AMD"], IBM: ["IBM"], "BRK-B": ["Berkshire"], "BRK-A": ["Berkshire"],
};
const SUFFIX = /\b(incorporated|corporation|company|limited|holdings?|group|technolog(?:y|ies)|platforms|networks|trust|wholesale|financial|manufacturing|brands|inc|corp|ltd|llc|plc|co|lp|sa|nv|ag|the|class [a-c]|registered)\b/gi;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 제목에서 찾을 회사 이름들. 법인 꼬리말을 떼고, 너무 짧으면 버린다. */
export function companyNames(ticker: string, names: Array<string | null | undefined>): string[] {
  const out = new Set<string>(ALIASES[ticker] ?? []);
  for (const n of names) {
    if (!n) continue;
    // 야후 짧은 이름은 31자에서 잘린다 ("Healthcare Realty Trust Incorpo") — 잘린 마지막 낱말은 버린다
    const whole = n.length >= 30 && !/[\s.)]$/.test(n) ? n.replace(/\s+\S+$/, "") : n;
    const plain = whole.replace(/\((the|new)\)/gi, " ").replace(/\.com\b/gi, "").replace(/\b([A-Z])\.([A-Z])\.?/g, "$1$2")
      .replace(/[,.]/g, " ").replace(/\s+/g, " ").trim();
    const core = plain.replace(SUFFIX, " ").replace(/\s*&\s*$/, "").replace(/[-\s]+$/, "").replace(/\s+/g, " ").trim();
    if (core.length >= 3) out.add(core);
  }
  return [...out];
}

/** 제목이 이 회사를 부르는가. 이름은 대문자로 시작하는 꼴 그대로, 티커는 단어와 헷갈리지 않는 것만. */
export function titleNames(title: string, ticker: string, names: string[]): number {
  const at: number[] = [];
  for (const n of names) {
    // "Blackberry"처럼 가운데 대문자만 다른 표기는 받되, 소문자로 시작하면 일반 단어로 본다
    const m = new RegExp(`(?<![\\w])${esc(n)}(?![\\w])`, "i").exec(title);
    if (m && (m[0][0] === n[0])) at.push(m.index);
  }
  const paren = title.indexOf(`(${ticker})`);
  if (paren >= 0) at.push(paren);
  if (ticker.length >= 3 && !WORD_TICKERS.has(ticker)) {
    const m = new RegExp(`(?<![\\w$])\\$?${esc(ticker)}(?![\\w])`).exec(title);
    if (m) at.push(m.index);
  }
  return at.length ? Math.min(...at) : -1;
}

/** 여러 종목 나열·시황 기사 */
const ROUNDUP = [
  /\b\d+ (?:[\w&'’-]+ ){0,5}(?:stocks?|companies|picks|names|plays|kings|etfs|newcomers|losers|winners)\b/i,
  /\bwinners and losers\b/i,
  /\b(?:most active|sector update|social buzz|year in review|stocks? to watch|stocks ranked|top movers|biggest movers|futures|composite index|in focus|premarket movers|longs up)\b/i,
  /\b(?:& \d+ more|and \d+ (?:more|others?))\b/i,
];
/** 언제나 나오는 투자 의견·가정 계산·매수 권유 */
const OPINION = [
  /\?\s*$/,
  /^\W*(?:opinion|analysis|buy)\b/i,
  /\bhistory says\b/i,
  /\b(?:\d+|key) (?:key |earnings )?(?:points?|takeaways?|notes?)\b/i, // 몇 달 전 실적을 다시 정리하는 틀
  /\?.*(?:here['’]s|what|buy|sell)/i,
  /\$[\d,.]+[KkMm]?(?: million)? (?:investment|invested|in )/i,
  /\b(?:prediction|predicts?|should you|is it time|how i['’]d|here['’]s what i|what it needs|what will it take|what next|how to play|still buying|chance at|returns today|trades? this|here['’]s where|crucial year|years? ago|take profits|buy more|to buy|buy now|buy, sell|a buy\b|easy buy|must[- ]own|better buy|buy the dip|too late|haven['’]t missed)\b/i,
  /\b(?:undervalued|overvalued|fair value|valuation|narrative|bull case|bear case|price target of|best[- ]case|biggest risk|real risk|cash risk|(?:one|a) big (?:warning|twist|risk|catch)|chilling warning|blunt warning|big warning|best bounce)\b/i,
  /\b(?:(?:more|less) than (?:the )?(?:broader )?market|outpaces|trending stock|what you should know|facts to know|key (?:metrics|numbers)|holders bought|stock fans|for the long (?:haul|term)|passive income|retirees|dividend (?:stocks?|kings?|raises?))\b/i,
  /\b(?:could|will|may|might) (?:it )?(?:be worth|hit|reach|become|rewrite|double|triple|soar)\b/i,
  /\b(?:by|in|for|into) 20[2-3]\d\b(?=.*(?:stock|buy|worth))/i,
  /\bprice target in 20\d\d\b/i,
  /\b(?:upside|top (?:ai |growth |tech )?stock|favorite|biggest bet|eyeing|fully priced|years? ahead|long-term investors|i love|not a buy|actually buy|take notice|wall street sees|vs\.)(?!\w)/i,
];

/**
 * 무슨 일이 있었는지를 전하는 말. 의견 기사는 표현이 끝없이 바뀌어 막는 목록만으로는 새므로,
 * 이런 말이 하나도 없는 제목은 쓰지 않는다.
 */
const EVENT = [
  /\b(?:jump(?:s|ed)?|surg(?:es?|ed)|soar(?:s|ed)?|rall(?:y|ies|ied)|gains?|gained|rises?|rose|climb(?:s|ed)?|climbing|rocket(?:s|ed)?|skyrocket(?:s|ed)?|pop(?:s|ped)|slid(?:es?)?|falls?|fell|drop(?:s|ped)|s[ai]nks?|plung(?:es?|ed)|tumbl(?:es?|ed)|slump(?:s|ed)?|crash(?:es|ed)|halt(?:s|ed)|(?:record|new|52-week) (?:high|low)|closed above)\b/i,
  /\b(?:announc(?:es?|ed)|reports?|reported|launch(?:es|ed)?|unveil(?:s|ed)?|acquir(?:es?|ed|ing)|acquisition|buyout|takeover|merger|deal|contract|partner(?:s|ed|ship)|collaborat\w*|agree(?:s|d|ment)|wins?|won|secur(?:es|ed)|sign(?:s|ed)|offering|fil(?:es|ed)|bankruptcy|chapter 11|lawsuit|su(?:es|ed)|settle(?:s|d|ment)?|probes?|investigat\w+|recall(?:s|ed)?|approv\w+|fda|trial|earnings|results|guidance|clos(?:es|ed) .*(?:deal|transactions?|offering))\b/i,
  /\b(?:rais(?:es?|ed)|cuts?|lower(?:s|ed)|upgrad\w+|downgrad\w+|initiat(?:es|ed)|backs|short(?:s|ed|ing)|bet against|stake|buys|bought|sells|sold|resign\w*|steps? down|appoint\w*|layoffs?|breach|hack(?:s|ed)?|cyberattacks?|attacks|joins?|joined|adds?|added|inclusion|delist\w*|reverse split|stock split|bans?|tariffs?|export|premiere|block(?:s|ed)|warns?|apologiz\w+)\b/i,
];

/** 틀에 맞춰 매일 찍어 내는 등락·가치평가 글이 대부분인 곳. 사건을 전하는 기사는 다른 매체에도 거의 언제나 있다 */
const TEMPLATED = new Set(["Zacks", "Trefis", "Simply Wall St.", "Insider Monkey"]);

export function isEvent(title: string): boolean { return EVENT.some(r => r.test(title)); }
export function isRoundup(title: string): boolean { return ROUNDUP.some(r => r.test(title)); }
export function isOpinion(title: string): boolean { return OPINION.some(r => r.test(title)); }

/** 이 회사 이야기로 쓸 수 있는 기사만, 앞에 둘수록 낫다: 주 종목 기사 → 제목에서 먼저 나오는 것 → 급증 시각과 가까운 것 */
export function pickNews(
  items: NewsItem[], q: { ticker: string; names: Array<string | null | undefined>; at: number },
): RelatedNews | null {
  const names = companyNames(q.ticker, q.names);
  const ok: Array<{ n: NewsItem; primary: boolean; gap: number }> = [];
  for (const n of items) {
    const title = n.title?.trim();
    if (!title || !n.url || !/^https:\/\//.test(n.url) || n.ts == null) continue;
    if (n.ts < q.at - RELATED.BEFORE_SEC || n.ts > q.at + RELATED.AFTER_SEC) continue;
    if (n.publisher && TEMPLATED.has(n.publisher.trim())) continue;
    const rel = n.relatedTickers ?? [];
    if (!rel.includes(q.ticker) || rel.filter(t => !t.startsWith("^")).length > RELATED.MAX_TICKERS) continue;
    if (titleNames(title, q.ticker, names) < 0) continue;
    if (rel.filter(t => t.length >= 2 && new RegExp(`(?<![\\w])${esc(t)}(?![\\w])`).test(title)).length >= 3) continue; // 제목에 티커를 셋 이상 늘어놓은 기사
    if (isRoundup(title) || isOpinion(title) || !isEvent(title)) continue;
    ok.push({ n, primary: rel.find(t => !t.startsWith("^")) === q.ticker, gap: Math.abs(n.ts - q.at) });
  }
  ok.sort((a, b) => Number(b.primary) - Number(a.primary) || a.gap - b.gap);
  const n = ok[0]?.n;
  return n ? { kind: "news", title: n.title!.trim(), url: n.url!, source: n.publisher?.trim() || "Yahoo Finance", ts: n.ts!, date: null, form: null, item: null } : null;
}

/** 뜻을 화면에 적을 수 있는 8-K 항목. 위에 있을수록 먼저 고른다. 번호 뜻은 SEC Form 8-K 양식의 항목 제목이다. */
export const ITEMS_8K = ["1.03", "3.01", "2.02", "2.01", "1.01", "1.05", "4.02", "5.01", "3.02", "5.02", "2.05", "1.02", "7.01", "8.01"] as const;
/** 내부자 거래(Form 4)처럼 늘 나오는 양식은 뺀다. 6-K 는 해외 회사의 수시 공시 */
export const RELATED_FORMS = /^(?:8-K|6-K|10-Q|10-K|S-1|SC 13D|SCHEDULE 13D)(?:\/A)?$/;

/** 급증 시각 앞뒤에 낸 SEC 공시. 제출일은 날짜뿐이라 창도 날짜로 본다. */
export function pickFiling(filings: SecFiling[], at: number, etDay: (sec: number) => string): RelatedNews | null {
  const from = etDay(at - RELATED.BEFORE_SEC), to = etDay(at + RELATED.AFTER_SEC);
  const f = filings.filter(x => RELATED_FORMS.test(x.form) && x.date >= from && x.date <= to)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))[0];
  if (!f) return null;
  const has = new Set((f.items ?? "").split(",").map(s => s.trim()));
  return { kind: "filing", title: null, url: f.url, source: "SEC", ts: null, date: f.date, form: f.form, item: ITEMS_8K.find(i => has.has(i)) ?? null };
}
