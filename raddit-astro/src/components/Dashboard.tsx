// raddit 메인 대시보드 — SolidJS 컴포넌트
// dashboard.html 1,126줄을 컴포넌트화. 모든 기능 100% 동등.
import { createSignal, createEffect, createComputed, onMount, onCleanup, createMemo, Show, For, type JSX } from "solid-js";
import { createChart, CandlestickSeries, HistogramSeries, LineSeries, ColorType, CrosshairMode, LineStyle, LineType, createSeriesMarkers } from "lightweight-charts";
import type { IChartApi, ISeriesApi, IPriceLine, UTCTimestamp, MouseEventParams, TickMarkFormatter, ISeriesMarkersPluginApi, SeriesMarker } from "lightweight-charts";
import { computeDivergences } from "../lib/indicators";
import { alignEstimate, alignMentions, overlayReadable, OVERLAY_MIN_BARS, OVERLAY_MIN_BARS_MONTH, signalDetailRange, toLineData, type MentionEstimateData, type MentionSeriesData, type OverlayPoint } from "../lib/mentionOverlay";
import { SessionBandsPrimitive, computeIntradaySessions } from "../lib/sessionBands";
import { BoundaryPrimitive, withAlpha } from "../lib/boundaryLine";
import { filterSummary, scopeText } from "../lib/filterSummary";
import { extSessionLabel, fmtPrice, fmtVol, sessionTag, stageName, type PriceSession } from "../lib/format";
import { analysisText, errText, fmtInt, intlLocale, makeT, periodLabel, themeLabel, timeAgo as timeAgoL, type Lang, type MsgKey, type T } from "../lib/i18n";
import LangToggle from "./LangToggle";
import Feedback from "./Feedback";
import { track } from "../lib/track";
import Help from "./Help";
import { chartTz, displayTz, fromKst, hmsLabel, timeLabel, tzLabel } from "../lib/displayTime";
import { tickerFromUrl, urlWithTicker } from "../lib/tickerUrl";
import SurgeBoard from "./SurgeBoard";
import type { RelatedState } from "../lib/relatedNews";
import SignalMap, { type MapPick, type MapSigInfo } from "./SignalMap";
import { sourceNote } from "../lib/sourceNote";
import type { MentionSourceInfo } from "../lib/mentionSource";
import { flipCapture, flipPlay, roll, rollDir } from "../lib/motion";
import { Sfx } from "../lib/sound";
import { WORD_TICKERS } from "../lib/wordTickers";
import { latestReddit } from "../lib/detailReddit";
import { redditPanel, redditSearchUrl, type RedditPanel } from "../lib/redditPanel";
import { gaugeDeg, gaugeValue, mentionTotals, rankMove, SORT_KEYS, sortRows, type SortKey } from "../lib/hype";

// ── 상수 ──
const FILTER_NAMES: Record<string, string> = {
  "wallstreetbets": "r/wallstreetbets",
  "pennystocks": "r/pennystocks", "stocks": "r/stocks",
  "investing": "r/investing", "shortsqueeze": "r/Shortsqueeze",
};
// 크립토 시장 (#93) — ApeWisdom 크립토 서브레딧 필터
const CRYPTO_FILTER_NAMES: Record<string, string> = {
  "CryptoCurrency": "r/CryptoCurrency",
  "Bitcoin": "r/Bitcoin", "CryptoMoonShots": "r/CryptoMoonShots",
  "ethtrader": "r/ethtrader",
};
const isCryptoTicker = (ticker: string) => /-USD$/.test(ticker);
/** 미국 상장 주식 — Yahoo 는 해외 거래소를 접미사(TSLA.TO·005930.KS)로, 미국 클래스주는 BRK-B 처럼 '-'로 쓴다 */
const isUSStockTicker = (ticker: string) => !isCryptoTicker(ticker) && !ticker.includes(".");
const RANGES = ["min", "day", "week", "month", "year"] as const;



// ── 유틸 ──
type Row = any;
function fmtM(v: number | null | undefined): string {
  if (v == null) return "-";
  const sign = v < 0 ? "-" : "";
  const a = Math.abs(v);
  if (a >= 1e12) return sign + "$" + (a / 1e12).toFixed(2) + "T";
  if (a >= 1e9) return sign + "$" + (a / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return sign + "$" + (a / 1e6).toFixed(1) + "M";
  if (a >= 1e3) return sign + "$" + (a / 1e3).toFixed(1) + "K";
  return sign + "$" + a.toFixed(0);
}
/** 내부자 거래 유형 (#91) — upstream.classifyInsiderText 결과. 라벨은 사전 ins.kind.* */
const INSIDER_KINDS = new Set(["sale", "purchase", "exercise", "award", "gift", "other"]);
/** epoch sec → "YYYY-MM-DD" (UTC — Yahoo 공시일은 자정 UTC) */
function ymdUTC(ts: number | null): string | null {
  return ts ? new Date(ts * 1000).toISOString().slice(0, 10) : null;
}
/**
 * 정규장 종가 대비 장외 등락 배지 HTML (#111). 장외 데이터가 없으면 빈 문자열.
 * 목록 표(데스크톱·모바일 공용)와 상세 모달이 모두 이 함수로 그린다.
 * 야간(OVERNIGHT)은 거래가 얇은 ATS 체결가라 "야간" 라벨에 night 클래스를 더해 구분한다.
 */
function extChgHtml(d: Row, lang: Lang): string {
  const label = extSessionLabel(d.session, lang);
  if (!label || d.extChg == null) return "";
  const night = d.session === "OVERNIGHT";
  const cls = (d.extChg > 0 ? "up" : d.extChg < 0 ? "down" : "flat") + (night ? " night" : "");
  const sign = d.extChg > 0 ? "+" : "";
  const note = night ? makeT(lang)("ext.nightNote") : "";
  const title = d.extPrice != null ? ` title="${label} ${fmtPrice(d.extPrice)}${note}"` : "";
  return `<span class="ext-chg ${cls}"${title}>${label} ${sign}${d.extChg.toFixed(1)}%</span>`;
}
/**
 * 굴러가는 숫자 (#211). k 를 주면 같은 k 의 직전 값에서 굴러간다 — 새로고침으로 행이 새로 그려져도
 * 바뀐 자리만 움직인다. flash 면 값이 오르내린 방향으로 칸을 잠깐 물들인다.
 */
const rollCache = new Map<string, string>();
function Roll(p: { v: string; k?: string; class?: string; flash?: boolean }) {
  let el!: HTMLSpanElement;
  createEffect(() => {
    const v = p.v, k = p.k;
    const old = k != null ? rollCache.get(k) : undefined;
    if (old != null && el.dataset.v == null) { el.dataset.v = old; el.textContent = old; }
    const prev = el.dataset.v;
    roll(el, v);
    if (p.flash && prev != null && prev !== v) {
      const c = el.closest("td") ?? el;
      const cls = rollDir(prev, v) > 0 ? "fl-up" : "fl-dn";
      c.classList.remove("fl-up", "fl-dn"); void (c as HTMLElement).offsetWidth; c.classList.add(cls);
      setTimeout(() => c.classList.remove(cls), 700);
    }
    if (k != null) rollCache.set(k, v);
  });
  return <span class={p.class} ref={el}>{""}</span>;
}

export default function Dashboard(props: { lang: Lang }) {
  // 화면 언어는 서버가 첫 요청에서 정한다(?lang > 쿠키 > Accept-Language). 바꾸면 새로고침한다 — LangToggle.
  const lang = props.lang;
  const t: T = makeT(lang);
  const loc = intlLocale(lang);
  const timeAgo = (ts: number | null) => timeAgoL(lang, ts);
  const fail = (err: any) => t("common.loadFailedMsg", { msg: errText(lang, err?.message) });
  // ── 시그널 ──
  const [rows, setRows] = createSignal<Row[]>([]);
  const [sortKey, setSortKey] = createSignal("mentions");
  const [sortDir, setSortDir] = createSignal(-1);
  const [marketVal, setMarketVal] = createSignal<"stocks" | "crypto">("stocks"); // 시장 토글 (#93)
  const [filterVal, setFilterVal] = createSignal("all-stocks");
  const [priceVal, setPriceVal] = createSignal("5");
  const [cryptoPriceVal, setCryptoPriceVal] = createSignal("0"); // 크립토 가격 필터 (#102) — 기본 전체(필터 없음)
  const [themeVal, setThemeVal] = createSignal("all"); // 테마 필터 (#85) — "all"이면 필터 없음
  const [loading, setLoading] = createSignal(false);
  const [status, setStatus] = createSignal("");
  const [statusError, setStatusError] = createSignal(false);
  const [snapshot, setSnapshot] = createSignal(t("common.loading"));
  const [scanned, setScanned] = createSignal(0);
  const [version, setVersion] = createSignal("v0.1.0");
  const [starCount, setStarCount] = createSignal<number | null>(null);
  // 보기 모드 (목록/스크리너) — localStorage 에 저장
  // 보기 모드 (목록/스크리너) — localStorage 저장. SSR/hydration 일치를 위해
  // 초기값은 'list' 고정, onMount 에서 localStorage 를 읽어 grid 로 전환.
  type ViewMode = "list" | "grid" | "signals";
  const [viewMode, setViewMode] = createSignal<ViewMode>("list");
  const switchView = (m: ViewMode) => { setViewMode(m); try { localStorage.setItem("raddit-view", m); } catch {} };
  // 상세는 모달 대신 세 번째 탭 (#211). 열린 종목은 탭에 남아 오가며 볼 수 있다.
  const [detailOn, setDetailOn] = createSignal(false);
  type Tab = "rank" | "signals" | "detail";
  const activeTab = (): Tab => (detailOn() ? "detail" : viewMode() === "signals" ? "signals" : "rank");
  let lastRankMode: "list" | "grid" = "list";
  const goTab = (tab: Tab) => {
    if (tab !== activeTab()) { sfx?.play("click"); track("tab", tab); }
    if (tab === "detail") { if (dlgOpen()) { setDetailOn(true); pushDetailUrl(dlgTicker()); } return; }
    if (detailOn()) leaveDetailUrl();
    setDetailOn(false);
    if (tab === "signals") switchView("signals");
    else if (viewMode() === "signals") switchView(lastRankMode);
  };
  createEffect(() => { const m = viewMode(); if (m !== "signals") lastRankMode = m; });

  // ── 종목별 주소와 뒤로 가기 (#244) — /?t=TSLA. 휴대폰 뒤로 가기가 사이트를 떠나지 않고 목록으로 온다 ──
  /** 이 탭에서 목록 위에 쌓은 상세 개수. 링크로 바로 열었으면 0 */
  const urlDepth = (): number => Number(history.state?.radditDetail) || 0;
  let listScroll = 0;
  function pushDetailUrl(ticker: string) {
    if (tickerFromUrl(location.href) === ticker) return;
    history.pushState({ radditDetail: urlDepth() + 1 }, "", urlWithTicker(location.href, ticker));
  }
  /** 상세를 떠난다 — 우리가 쌓은 만큼 되돌아가고, 링크로 바로 열었으면 주소에서 종목만 지운다 */
  function leaveDetailUrl() {
    if (!tickerFromUrl(location.href)) return;
    const n = urlDepth();
    if (n > 0) history.go(-n);
    else history.replaceState(null, "", urlWithTicker(location.href, null));
    restoreListScroll();
  }
  const restoreListScroll = () => { const y = listScroll; requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "auto" })); };
  function onPopState() {
    const tk = tickerFromUrl(location.href);
    if (!tk) { if (detailOn()) { setDetailOn(false); restoreListScroll(); } return; }
    if (dlgOpen() && dlgTicker() === tk) setDetailOn(true);
    else openDetail(tk);
  }
  // 효과음 (#211) — 기본 꺼짐. 클라이언트에서만 만든다.
  let sfx: Sfx | null = null;
  const [soundOn, setSoundOn] = createSignal(false);
  const toggleSound = () => { if (!sfx) return; sfx.set(!sfx.on); setSoundOn(sfx.on); };
  const [clock, setClock] = createSignal("");

  // 📡 신호 뷰 (#128) — 레딧 언급 급증 × 가격 단계. 기존 ⚡ 급등·🔥 Hype 탭을 합쳤다(D12).
  type Stage = "early" | "active" | "down";
  type Level = "strong" | "surge" | "watch";
  interface SignalRow {
    ticker: string; name: string | null; stage: Stage; level: Level;
    mentions: number; baseline: number; baseline_src: "7d" | "24h"; ratio: number; delta: number;
    accel_1h: number | null; rank: number; rank_24h_ago: number | null;
    price: number | null; price_session?: PriceSession | null; regular_price?: number | null;
    p1: number | null; p5: number | null; market_state: string | null;
    p1_overnight?: boolean; flags: string[]; first_seen: number | null; stage_since: number | null; prev_stage: Stage | null;
    news: "none" | "recent" | "unknown" | null; news_title: string | null; news_url: string | null;
    short_vol_pct: number | null;
    related?: RelatedState;
  }
  interface UnrelatedRow {
    ticker: string; name: string | null; price: number | null; price_session?: PriceSession | null; regular_price?: number | null;
    p1: number | null; p5: number | null;
    mentions: number; market_state: string | null; p1_overnight?: boolean; source: "watch" | "screener"; short_vol_pct: number | null;
  }
  const [sigRows, setSigRows] = createSignal<SignalRow[]>([]);
  const [sigUnrelated, setSigUnrelated] = createSignal<UnrelatedRow[]>([]);
  // 23/5 거래(2026-12-06~): 서버가 ET 벽시계로 판정한 현재 세션. 야간 가격은 참고용으로 구분해 보인다.
  type Session = "overnight" | "pre" | "regular" | "post" | "closed";
  const [sigSession, setSigSession] = createSignal<Session | null>(null);
  const [sigErr, setSigErr] = createSignal("");
  const [sigMode, setSigMode] = createSignal<string | null>(null);
  /** 한 번이라도 받았나 — 받기 전을 "급증 없음"으로 보이지 않게 */
  const [sigLoaded, setSigLoaded] = createSignal(false);
  // 언급 수의 출처 — 목록과 신호는 따로 받으므로 따로 든다
  const [src, setSrc] = createSignal<MentionSourceInfo | null>(null);
  const [sigSrc, setSigSrc] = createSignal<MentionSourceInfo | null>(null);
  const srcNote = () => marketVal() === "stocks" ? sourceNote(lang, viewMode() === "signals" ? sigSrc() : src()) : null;
  const altSrc = () => marketVal() === "stocks" && src() != null && src()!.id !== "apewisdom";
  const [sigLoading, setSigLoading] = createSignal(false);
  const [unrelOpen, setUnrelOpen] = createSignal(false);
  // 최근 7일 신호 기록 (F2) — 사실만: 언제·어떤 등급·그때 가격·저장된 최근 가격
  interface HistRow {
    ticker: string; kind: string; stage: Stage; level: "strong" | "surge" | "watch" | null; detected_at: number;
    mentions: number | null; baseline: number | null; ratio: number | null; price: number | null;
    last_price: number | null; change_pct: number | null;
  }
  const [histOpen, setHistOpen] = createSignal(false);
  const [sigHist, setSigHist] = createSignal<HistRow[] | null>(null);
  const [sigHistErr, setSigHistErr] = createSignal(false);
  let sigHistAt = 0;
  const loadSigHist = async () => {
    if (Date.now() - sigHistAt < 300_000 && sigHist()) return;
    sigHistAt = Date.now();
    try {
      const res = await fetch("/api/signal-history", { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(String(res.status));
      setSigHist(((await res.json()).items ?? []) as HistRow[]);
      setSigHistErr(false);
    } catch { setSigHistErr(true); sigHistAt = 0; }
  };

  const loadSignals = async () => {
    setSigLoading(true);
    try {
      const res = await fetch("/api/signals?market=stocks", { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      setSigRows(d.items ?? []);
      setSigUnrelated(d.unrelated ?? []);
      setSigSession(d.session ?? null);
      setSigSrc(d.source ?? null);
      setSigMode(d.baseline?.mode ?? null);
      setSigErr("");
      setSigLoaded(true);
    } catch {
      setSigErr(t("sig.loadFailed"));
    } finally {
      setSigLoading(false);
    }
  };

  // 첫 화면 급증 칸과 신호 뷰 모두 60초 갱신 (서버 폴러가 90초마다 계산, 응답은 서버 메모리에서 나온다)
  createEffect(() => {
    if (marketVal() !== "stocks") return;
    if (viewMode() === "signals") loadSigHist();
    loadSignals();
    const id = setInterval(() => { if (!document.hidden) loadSignals(); }, 60_000);
    onCleanup(() => clearInterval(id));
  });
  // 서버가 막 켜져 소식을 아직 못 붙였으면 1분을 기다리지 않고 몇 번만 다시 본다
  let relatedTries = 0;
  createEffect(() => {
    if (!sigRows().some(r => r.related?.status === "pending") || relatedTries >= 3) return;
    relatedTries++;
    const id = setTimeout(loadSignals, 8_000);
    onCleanup(() => clearTimeout(id));
  });

  const sessionLabel = (s: Session) => t(`sig.session.${s}`);
  /** 당일(p1) 칸 툴팁 — 어떤 세션 가격이 섞였는지 밝힌다. */
  const p1Title = (state: string | null, overnight?: boolean) => overnight
    ? t("sig.p1.overnight")
    : state === "OVERNIGHT" ? t("sig.p1.overnightNone")
    : state && state !== "REGULAR" ? t("sig.p1.ext") : t("sig.p1.regular");
  const OvernightTag = (props: { on?: boolean }) => (
    <Show when={props.on}><br /><span class="sig-flag sig-night" title={t("sig.nightTitle")}>{t("sess.overnight")}</span></Show>
  );
  const fmtPct = (v: number | null) => v == null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
  /** 가격 + 어떤 세션 가격인지. 정규장이면 태그 없음. */
  const PriceCell = (props: { price: number | null; session?: PriceSession | null }) => (
    <>{props.price != null ? fmtPrice(props.price) : "-"}<Show when={props.session && props.session !== "regular"}>
      <br /><span class="sig-flag" title={t("sig.extTitle")}>{sessionTag(lang, props.session!)}</span></Show></>
  );
  const pctClass = (v: number | null) => `pill ${v == null || v === 0 ? "flat" : v > 0 ? "up" : "down"}`;

  // 상세 모달
  const [dlgOpen, setDlgOpen] = createSignal(false);
  const [dlgTicker, setDlgTicker] = createSignal("");
  const [dlgName, setDlgName] = createSignal("");
  const [dlgPrice, setDlgPrice] = createSignal("");
  const [dlgChgHtml, setDlgChgHtml] = createSignal("");
  const [dlgRedditInfo, setDlgRedditInfo] = createSignal("");
  const [dlgRange, setDlgRange] = createSignal("day");
  const [dlgStatus, setDlgStatus] = createSignal("");
  const [dlgSummary, setDlgSummary] = createSignal("");
  const [dlgIndicators, setDlgIndicators] = createSignal<[string, string][]>([]);
  const [dlgSignals, setDlgSignals] = createSignal<{tone:string;label:string;text:string}[]>([]);
  const [chartMeta, setChartMeta] = createSignal("");
  const [chartDim, setChartDim] = createSignal(false);
  const [chartMsg, setChartMsg] = createSignal("");
  const [fltOpen, setFltOpen] = createSignal(false);
  const fltLabel = createMemo(() => {
    const f = filterVal(), crypto = marketVal() === "crypto";
    const sub = crypto
      ? (f === "all-crypto" ? null : CRYPTO_FILTER_NAMES[f] || f)
      : (f === "all-stocks" ? null : f === "shortsqueeze" ? "r/Shortsqueeze" : "r/" + f);
    return filterSummary(lang, { market: marketVal(), sub, price: priceVal(), cryptoPrice: cryptoPriceVal(), theme: themeVal() });
  });
  // 다이버전스 화살표는 기본 끔 — 켜 두면 매매 신호처럼 읽힌다 (감사 D2)
  const [showDiv, setShowDiv] = createSignal(false);
  // 레딧 언급 겹침 (#187) — 종목별 시간 언급 이력(/api/mention-series)을 봉 시각에 맞춰 왼쪽 축에
  const [showMention, setShowMention] = createSignal(true);
  const [mentionNote, setMentionNote] = createSignal("");
  /** 범례 숫자(배율·상관)는 글자 대신 툴팁으로 (점검 D10) */
  const [mentionTip, setMentionTip] = createSignal("");
  /** 언급 선을 실제로 그렸는가 — 범례·차트 높이·5분봉 전환 버튼을 여기에 맞춘다 */
  const [menDrawn, setMenDrawn] = createSignal(false);
  const [menSwitch, setMenSwitch] = createSignal(false);
  /** 보관소 추정 점선을 그렸는가 (#199) — 범례에 추정 항목을 붙인다 */
  const [menEstDrawn, setMenEstDrawn] = createSignal(false);
  /** 서버 언급 이력 첫 시각 — 신호 탭에서 연 상세의 기본 범위를 정한다 */
  let mentionSince: number | null = null;
  /** 받은 언급 이력. err=true 는 조회 실패 — 정상적인 빈 이력("이력 없는 종목")과 구분한다 */
  /** est: 이력 시작 전 보관소 추정 (#199) — 백필·보정을 통과한 종목만 */
  type MentionEst = MentionEstimateData & { ratio: number; corr: number; until: number; complete?: boolean };
  let mentionData: { ticker: string; data: MentionSeriesData & { since: number | null; est?: MentionEst | null } | null; err: boolean; at: number } | null = null;
  /** 신호 탭에서 자동으로 고른 범위인 종목 — 이력 길이를 받은 뒤 보정한다. 사용자가 범위를 누르면 비운다. */
  let autoRangeTicker: string | null = null;
  /** 열린 상세에서 언급 이력을 다시 받는 주기 — 서버 캐시(300초)와 맞춘다 */
  const MENTION_REFRESH_MS = 300_000;
  let mentionByTime = new Map<number, OverlayPoint>();
  let mentionSeq = 0;
  const [bidAskPct, setBidAskPct] = createSignal<number | null>(null);

  // 게시물
  const [redditPosts, setRedditPosts] = createSignal<{title:string;url:string|null;subreddit:string|null;ts:number|null}[]>([]);
  const [redditEmpty, setRedditEmpty] = createSignal("");
  /** 게시물 칸 제목·안내 — 받기 전이나 실패면 null */
  const [redditInfo, setRedditInfo] = createSignal<RedditPanel | null>(null);
  const [newsPosts, setNewsPosts] = createSignal<{title:string;publisher?:string;url?:string;ts?:number}[]>([]);
  const [newsEmpty, setNewsEmpty] = createSignal("");
  // SEC 펀더멘털(공시·재무)
  const [fund, setFund] = createSignal<{cik:string|null; filings:{form:string;date:string;docDesc:string|null;url:string}[]; financials:any|null} | null>(null);
  const [fundLoading, setFundLoading] = createSignal(false);
  const [fundError, setFundError] = createSignal("");
  // 공매도 (#76) — /api/short (Yahoo 격주 잔고 + FINRA 전일 거래 비중)
  interface ShortData {
    interest: { shares_short: number | null; shares_short_prior: number | null;
      short_ratio: number | null; short_pct_float: number | null;
      short_pct_out: number | null; date_short_interest: number | null } | null;
    daily: { date: string; short_vol_pct: number } | null;
    error: string | null;
  }
  const [shortD, setShortD] = createSignal<ShortData | null>(null);
  const [shortLoading, setShortLoading] = createSignal(false);
  // 내부자 매매 (#91) — /api/insider (Yahoo 가 집계한 SEC Form 4 6개월 요약 + 최근 거래)
  interface InsiderData {
    activity: { period: string | null; buy_count: number | null; buy_shares: number | null;
      sell_count: number | null; sell_shares: number | null; net_shares: number | null;
      net_pct_shares: number | null; total_insider_shares: number | null } | null;
    transactions: { filer_name: string | null; relation: string | null; text: string | null;
      shares: number | null; value: number | null; date: number | null;
      kind: "sale" | "purchase" | "exercise" | "award" | "gift" | "other" }[];
    error: string | null;
  }
  const [insiderD, setInsiderD] = createSignal<InsiderData | null>(null);
  const [insiderLoading, setInsiderLoading] = createSignal(false);
  const [stSent, setStSent] = createSignal<{bullish_pct:number|null; messages:{body:string;username:string;ts:number|null;sentiment:string|null}[]; total:number; tagged:number} | null>(null);
  const [stEmpty, setStEmpty] = createSignal("");
  const [stEnabled, setStEnabled] = createSignal(false);

  // Changelog
  const [clOpen, setClOpen] = createSignal(false);
  const [clHtml, setClHtml] = createSignal(`<div class="cl-loading">${t("common.loading")}</div>`);

  // 검색
  const [searchInput, setSearchInput] = createSignal("");
  const [searchDrop, setSearchDrop] = createSignal(false);
  const [searchItems, setSearchItems] = createSignal<{ticker:string;name:string|null;exchange:string|null}[]>([]);
  const [searchEmpty, setSearchEmpty] = createSignal("");

  // refs
  let chartWrapRef: HTMLDivElement | undefined;
  let chartContainerRef: HTMLDivElement | undefined;
  let chart: IChartApi | null = null;
  let candleSeries: ISeriesApi<"Candlestick"> | null = null;
  let sessionBands: SessionBandsPrimitive | null = null;
  let divMarkers: ISeriesMarkersPluginApi<any> | null = null;
  let volSeries: ISeriesApi<"Histogram"> | null = null;
  let ma20Series: ISeriesApi<"Line"> | null = null;
  let ma50Series: ISeriesApi<"Line"> | null = null;
  let bbUpSeries: ISeriesApi<"Line"> | null = null;
  let bbLowSeries: ISeriesApi<"Line"> | null = null;
  let menMSeries: ISeriesApi<"Line"> | null = null;
  let menBSeries: ISeriesApi<"Line"> | null = null;
  let menKSeries: ISeriesApi<"Line"> | null = null;
  /** 보관소 추정 점선 (#199) */
  let menESeries: ISeriesApi<"Line"> | null = null;
  /** 실측 시작 경계 표시 (#199) */
  let menBoundary: BoundaryPrimitive | null = null;
  /** 툴팁용 — 봉 시각 → 보관소 추정 값 */
  let estByTime = new Map<number, number>();
  let dlgSeq = 0;
  let dlgTimer: ReturnType<typeof setTimeout> | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let searchSeq = 0;

  const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  let miniChartEls: HTMLDivElement[] = [];

  // 스크리너 미니 차트 — IntersectionObserver 로 뷰포트 진입 시 지연 마운트.
  // /api/spark 는 services.getDaily(10분 캐시) 재사용. 캔들+다이버전스 마커용 OHLC 내림 (상세모달 일간차트와 1:1).
  function mountMiniChart(container: HTMLDivElement, ticker: string) {
    let chart: any = null;
    let cancelled = false;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          io.disconnect();
          if (cancelled) return;
          const up = cssVar("--up"), down = cssVar("--down");
          chart = createChart(container, {
            autoSize: true, layout: { attributionLogo: false, background: { type: ColorType.Solid, color: "transparent" }, textColor: "transparent" },
            grid: { vertLines: { visible: false }, horzLines: { visible: false } },
            rightPriceScale: { visible: false }, timeScale: { visible: false },
            crosshair: { mode: CrosshairMode.Normal, vertLine: { visible: false }, horzLine: { visible: false } }, handleScale: false, handleScroll: false,
          });
          // 상세모달 일간차트와 1:1 — 캔들 + RSI/MACD 다이버전스 마커
          const candle = chart.addSeries(CandlestickSeries, { upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down, priceLineVisible: false, lastValueVisible: false });
          const divMk = createSeriesMarkers(candle, []);
          candle.priceScale().applyOptions({ scaleMargins: { top: 0, bottom: 0 } }); // 미니 차트 위아래 꽉 채움 (납작 방지)
          fetch(`/api/spark?ticker=${encodeURIComponent(ticker)}`).then(r => r.json()).then(d => {
            if (cancelled || !chart) return;
            const pts: any[] = d.points || [];
            if (pts.length > 1) {
              candle.setData(pts.map((p: any) => ({ time: p.t as UTCTimestamp, open: p.o, high: p.h, low: p.l, close: p.c })));
              const divs = computeDivergences(pts.map((p: any) => ({ t: p.t, o: p.o, h: p.h, l: p.l, c: p.c, v: p.v ?? null })));
              const markers: SeriesMarker<any>[] = divs.map((dv) => ({
                time: dv.t as UTCTimestamp,
                position: dv.type === "bull" ? "belowBar" : "aboveBar",
                shape: dv.type === "bull" ? "arrowUp" : "arrowDown",
                color: dv.type === "bull" ? up : down,
              }));
              markers.sort((a, b) => (a.time as number) - (b.time as number));
              divMk.setMarkers(markers);
              chart.timeScale().fitContent();
            }
          }).catch(() => {});
        }
      }
    }, { rootMargin: "120px" });
    io.observe(container);
    // 카드 dispose(<Show>/<For> 교체·새로고침·뷰전환) 시 인스턴스 누수 방지 —
    // Solid 소유권에 연결된 onCleanup (페이지 언마운트용 miniChartEls 루프는 안전망으로 유지)
    onCleanup(() => { cancelled = true; io.disconnect(); if (chart) { chart.remove(); chart = null; } });
    miniChartEls.push(container);
    (container as any)._cleanup = () => { cancelled = true; io.disconnect(); if (chart) { chart.remove(); chart = null; } };
  }

  // ── 데이터 로드 ──
  async function load() {
    setLoading(true);
    setStatus(t("ctl.loadingData"));
    setStatusError(false);
    try {
      const market = marketVal();
      const maxPrice = market === "crypto" ? cryptoPriceVal() : priceVal();
      // 크립토는 종목당 언급량이 주식보다 훨씬 적어 min_mentions=2 기준이면 코인 종류가 지나치게 좁아짐
      const minMentions = market === "crypto" ? 1 : 2;
      const res = await fetch(`/api/data?market=${market}&filter=${encodeURIComponent(filterVal())}&max_price=${maxPrice}&min_mentions=${minMentions}`);
      const data = await res.json();
      if (!res.ok) throw new Error(errText(lang, data.error, res.status));
      // 단어형 티커(일반 단어·약어 충돌)는 숨기지 않고 '단어 티커' 꼬리표만 단다 (B3) — 실제 종목일 수도 있다
      const filtered = data.items.map((d: Row) => ({
        ...d,
        price: d.quote ? d.quote.price : null,
        chg: d.quote ? d.quote.day_change_pct : null,
        vol: d.quote ? d.quote.volume : null,
        // 장외 시세 (#111) — 정규장 등락률은 장외에 고정되므로 별도 칸으로 병기
        session: d.quote ? d.quote.market_state ?? null : null,
        extChg: d.quote ? d.quote.ext_change_pct ?? null : null,
        extPrice: d.quote ? d.quote.ext_price ?? null : null,
        bidAskPct: d.buy_ratio_pct ?? null,
        bidAskTotal: d.bidAskTotal ?? null,
        noPrev: data.source != null && data.source.id !== "apewisdom",
      }));
      setSrc(data.source ?? null);
      setRows(filtered);
      setScanned(data.scanned);
      setSnapshot(t("header.asOf", { t: fromKst(data.generated_at, lang), tz: tzLabel(lang) }));
      setStatus("");
    } catch (err: any) {
      setStatus(fail(err));
      setStatusError(true);
      if (!rows().length) setSnapshot(t("common.loadFailed"));
    } finally {
      setLoading(false);
    }
  }

  // 시장 토글 (#93) — 같은 버튼으로 주식 ⇄ 크립토 전환, 서브레딧 필터도 시장 기본값으로 리셋
  function toggleMarket() {
    const next = marketVal() === "stocks" ? "crypto" : "stocks";
    setMarketVal(next);
    setFilterVal(next === "crypto" ? "all-crypto" : "all-stocks");
    setThemeVal("all"); // 시장별 테마 종류가 달라 선택값 초기화
    load();
  }

  // ── 정렬 ──
  function toggleSort(key: string) {
    if (sortKey() === key) setSortDir(-sortDir());
    else { setSortKey(key); setSortDir(-1); }
  }

  // 테마 필터 (#85) — 현재 로드된 종목 중 실제 존재하는 테마만 드롭다운에 노출
  const themeOptions = createMemo(() => {
    const set = new Set<string>();
    for (const r of rows()) for (const th of r.themes ?? []) set.add(th);
    return [...set].sort((a, b) => themeLabel(lang, a).localeCompare(themeLabel(lang, b), loc));
  });

  const filteredRows = createMemo(() => {
    const r = rows();
    return themeVal() === "all" ? r : r.filter((x: Row) => (x.themes ?? []).includes(themeVal()));
  });

  const boardTitle = createMemo(() => {
    if (viewMode() === "signals") return t("board.signals");
    const theme = themeVal() !== "all" ? ` · ${themeLabel(lang, themeVal())}` : "";
    const n = filteredRows().length;
    if (marketVal() === "crypto") {
      const name = filterVal() === "all-crypto" ? t("ctl.allCrypto") : CRYPTO_FILTER_NAMES[filterVal()] || filterVal();
      const price = Number(cryptoPriceVal()) > 0 ? t("board.cryptoPrice", { p: cryptoPriceVal() }) : "";
      return t("board.crypto", { name, price, theme, n });
    }
    const name = filterVal() === "all-stocks" ? t("ctl.allStocksSubs") : FILTER_NAMES[filterVal()] || filterVal();
    return Number(priceVal()) > 0
      ? t("board.stocksPenny", { name, p: priceVal(), theme, n })
      : t("board.stocksAll", { name, theme, n });
  });

  const sortedRows = createMemo(() => {
    const r = filteredRows();
    if (!r.length) return [];
    return sortRows(r, sortKey(), sortDir());
  });

  const maxMentions = createMemo(() => {
    const r = filteredRows();
    return r.length ? Math.max(...r.map(x => x.mentions)) : 1;
  });

  /** 계기판 숫자의 범위 — "$5 미만 8종목" (점검 D5) */
  const meterScope = () => scopeText(lang, { market: marketVal(), maxPrice: marketVal() === "stocks" ? Number(priceVal()) : 0, n: rows().length });
  const tiles = createMemo(() => {
    const r = filteredRows();
    const priced = r.filter((x: Row) => x.chg != null);
    const topMover = priced.length ? priced.reduce((a: Row, b: Row) => (b.chg > a.chg ? b : a)) : null;
    const topClean = r.length ? r.reduce((a: Row, b: Row) => (b.mentions > a.mentions ? b : a)) : null;
    return { scanned: scanned(), rowsLen: r.length, maxPrice: Number(priceVal()), topMover, topClean };
  });

  // ── 차트 (lightweight-charts) ──
  let currentTipFmt: Intl.DateTimeFormat = new Intl.DateTimeFormat(loc, { timeZone: displayTz(lang) });
  let baselineLine: IPriceLine | null = null;
  let mqListener: ((e: MediaQueryListEvent) => void) | null = null;
  let lastChartData: any = null;
  let lastRange: string | null = null;

  function applyTheme() {
    if (!chart) return;
    const ink3 = cssVar("--ink-3"), line = cssVar("--line"), card = cssVar("--card");
    chart.applyOptions({
      layout: { textColor: ink3, background: { type: ColorType.Solid, color: card } },
      grid: { vertLines: { color: line }, horzLines: { color: line } },
      rightPriceScale: { borderColor: line },
      timeScale: { borderColor: line },
      crosshair: { vertLine: { color: ink3, labelBackgroundColor: card }, horzLine: { color: ink3, labelBackgroundColor: card } },
    });
    const up = cssVar("--up"), down = cssVar("--down");
    candleSeries?.applyOptions({ upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down });
    volSeries?.applyOptions({ color: cssVar("--bar") });
    ma20Series?.applyOptions({ color: cssVar("--accent") });
    ma50Series?.applyOptions({ color: cssVar("--ma-slow") });
    bbUpSeries?.applyOptions({ color: ink3 });
    bbLowSeries?.applyOptions({ color: ink3 });
    menMSeries?.applyOptions({ color: cssVar("--mention") });
    menESeries?.applyOptions({ color: withAlpha(cssVar("--mention"), EST_ALPHA) });
    menBoundary?.setStyle(boundaryStyle());
    menBSeries?.applyOptions({ color: faint(cssVar("--mention-b")) });
    menKSeries?.applyOptions({ color: faint(cssVar("--mention-k")) });
  }

  function ensureChart() {
    if (chart || !chartContainerRef) return;
    const ink3 = cssVar("--ink-3"), line = cssVar("--line"), card = cssVar("--card");
    chart = createChart(chartContainerRef, {
      autoSize: true,
      layout: { attributionLogo: false, background: { type: ColorType.Solid, color: card }, textColor: ink3 },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: ink3, labelBackgroundColor: card },
        horzLine: { color: ink3, labelBackgroundColor: card },
      },
      rightPriceScale: { borderColor: line },
      timeScale: { borderColor: line, timeVisible: true, secondsVisible: false },
      grid: { vertLines: { color: line }, horzLines: { color: line } },
      // 가격 포맷은 시리즈별(priceFormat custom)로 준다. 전역 priceFormatter 는 거래량 축까지
      // $9191500.00 처럼 달러로 찍었다 (#174).
      localization: {
        timeFormatter: (t: number) => currentTipFmt.format(new Date(t * 1000)),
      },
    });
    // 레딧 언급은 이동평균선처럼 가격 칸 위에 그린다 (#217). 단위가 달라(회) 자기 오버레이 눈금("men")을 쓰고
    // 그 눈금은 숨긴다 — 가격 눈금을 누르지 않고 차트 전체 높이를 쓴다. 캔들보다 먼저 만들어 캔들 뒤에 그린다.
    // 시간축은 가격과 하나라 봉 칸·세로 격자·십자선이 그대로 맞는다(#215). 값은 툴팁, 선 종류는 범례로 읽는다.
    // 언급 수는 음수가 없다 — 자동 범위 하한을 0 에 붙인다
    const menFmt = { type: "custom" as const, formatter: (v: number) => (v < 0 ? "" : t("chart.menUnit", { n: Math.round(v) })), minMove: 0.1 };
    const menScale = (base: () => any) => {
      const r = base();
      return r ? { ...r, priceRange: { minValue: 0, maxValue: Math.max(r.priceRange.maxValue, 4) } } : r;
    };
    const menOpts: any = { priceScaleId: MEN_SCALE, priceFormat: menFmt, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: menScale };
    // 평소·×3 기준은 같은 눈금에 옅게 — 언급 선과 캔들을 가리지 않게
    menKSeries = chart.addSeries(LineSeries, { color: faint(cssVar("--mention-k")), lineWidth: 1, lineStyle: LineStyle.SparseDotted, ...menOpts });
    menBSeries = chart.addSeries(LineSeries, { color: faint(cssVar("--mention-b")), lineWidth: 1, lineStyle: LineStyle.Dashed, ...menOpts });
    menMSeries = chart.addSeries(LineSeries, { color: cssVar("--mention"), lineWidth: 2, ...menOpts });
    // 보관소 추정(#199): 같은 눈금·같은 색을 70% 로, 점선 — 실측(진한 실선)보다 약하되 분명히 보이게.
    // 경계는 세로선 하나와 "← 추정 | 실측 →" 글자로 못박는다 (감사 D1)
    menESeries = chart.addSeries(LineSeries, { color: withAlpha(cssVar("--mention"), EST_ALPHA), lineWidth: 2, lineStyle: LineStyle.Dotted, ...menOpts });
    menBoundary = new BoundaryPrimitive(boundaryStyle());
    menMSeries.attachPrimitive(menBoundary);
    chart.priceScale(MEN_SCALE).applyOptions({ scaleMargins: { top: 0.08, bottom: 0.02 } });
    const up = cssVar("--up"), down = cssVar("--down");
    candleSeries = chart.addSeries(CandlestickSeries, {
      priceFormat: { type: "custom", formatter: fmtPrice, minMove: 0.001 },
      upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down,
    });
    sessionBands = new SessionBandsPrimitive(cssVar("--session-tint"));
    candleSeries.attachPrimitive(sessionBands);
    divMarkers = createSeriesMarkers(candleSeries, []);
    // 거래량 꼬리표는 가격 눈금을 덮는다 — 값은 툴팁으로 읽는다 (점검 D9)
    volSeries = chart.addSeries(HistogramSeries, { priceFormat: { type: "custom", formatter: fmtVol }, priceScaleId: "", color: cssVar("--bar"), lastValueVisible: false, priceLineVisible: false });
    chart.priceScale("").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    // 오버레이(MA/BB)는 가격 스케일 자동범위 산정에서 제외 — 캔들 데이터만으로 Y축을 정해
    // 넓은 BB 밴드가 캔들을 찌그러뜨리는 것을 방지 (구 Canvas 차트와 동일 동작: 오버레이는 clip)
    const lineOpts: any = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null };
    ma20Series = chart.addSeries(LineSeries, { color: cssVar("--accent"), lineWidth: 2, ...lineOpts });
    // 50일선은 실선 — 점선은 '기준·추정'에만 쓴다 (감사 D1)
    ma50Series = chart.addSeries(LineSeries, { color: cssVar("--ma-slow"), lineWidth: 2, ...lineOpts });
    bbUpSeries = chart.addSeries(LineSeries, { color: ink3, lineWidth: 1, ...lineOpts });
    bbLowSeries = chart.addSeries(LineSeries, { color: ink3, lineWidth: 1, ...lineOpts });
    chart.subscribeCrosshairMove(onCrosshair);
  }

  function destroyChart() {
    if (chart) { chart.remove(); chart = null; }
    candleSeries = volSeries = ma20Series = ma50Series = bbUpSeries = bbLowSeries = null;
    menMSeries = menBSeries = menKSeries = menESeries = null;
    menBoundary = null;
    divMarkers = null;
    baselineLine = null;
    sessionBands = null;
  }

  function clearChart(msg?: string) {
    hideTip();
    lastRange = null;
    lastChartData = null;
    candleSeries?.setData([]);
    divMarkers?.setMarkers([]);
    volSeries?.setData([]);
    ma20Series?.setData([]);
    ma50Series?.setData([]);
    bbUpSeries?.setData([]);
    bbLowSeries?.setData([]);
    clearMentions();
    if (baselineLine && candleSeries) { candleSeries.removePriceLine(baselineLine); baselineLine = null; }
    setChartMsg(msg || "");
    setChartMeta("");
  }

  function hideTip() {
    const tip = document.getElementById("chart-tip");
    if (tip) tip.hidden = true;
  }

  function onCrosshair(param: MouseEventParams) {
    const tip = document.getElementById("chart-tip");
    const wrap = chartWrapRef;
    if (!tip || !wrap || !param.time || !param.point || !candleSeries) { hideTip(); return; }
    const d = param.seriesData.get(candleSeries) as { open?: number; high?: number; low?: number; close: number } | undefined;
    if (!d) { hideTip(); return; }
    const o = d.open ?? d.close;
    tip.hidden = false;
    tip.innerHTML = "";
    const strong = document.createElement("strong"); strong.textContent = fmtPrice(d.close);
    const ohlc = document.createElement("span");
    ohlc.textContent = t("chart.tipOhlc", { o: fmtPrice(o), h: fmtPrice(d.high ?? d.close), l: fmtPrice(d.low ?? d.close) });
    const vd = volSeries ? param.seriesData.get(volSeries) as { value?: number } | undefined : undefined;
    const sub = document.createElement("span");
    sub.textContent = currentTipFmt.format(new Date((param.time as number) * 1000)) + (vd?.value ? t("chart.tipVol", { v: fmtVol(vd.value) }) : "");
    tip.append(strong, ohlc, sub);
    const mp = showMention() ? mentionByTime.get(param.time as number) : undefined;
    const ep = showMention() && !mp ? estByTime.get(param.time as number) : undefined;
    if (mp || ep != null) {
      const men = document.createElement("span");
      men.className = "tip-men";
      men.textContent = mp
        ? t("chart.tipMen", { m: mp.m }) + (mp.b != null ? t("chart.tipBase", { b: mp.b.toFixed(1) }) : "")
        : t("chart.tipMenEst", { m: Math.round(ep!) });
      tip.append(men);
    }
    const lift = mp || ep != null ? 82 : 64;
    tip.style.left = Math.min(param.point.x + 12, wrap.clientWidth - tip.offsetWidth - 8) + "px";
    tip.style.top = (param.point.y - lift < 4 ? param.point.y + 14 : param.point.y - lift) + "px";
  }

  const axisTickFormatter = (range: string): TickMarkFormatter => (time, tickType) => {
    const d = new Date((time as number) * 1000);
    const opts: Intl.DateTimeFormatOptions = {};
    if (range === "min") {
      if (tickType <= 1) opts.month = "numeric";
      else if (tickType === 2) { opts.month = "numeric"; opts.day = "numeric"; }
      else { opts.hour = "2-digit"; opts.minute = "2-digit"; opts.hour12 = false; }
    } else {
      if (tickType === 0) opts.year = "numeric";
      else if (tickType === 1) { opts.year = "2-digit"; opts.month = "numeric"; }
      else { opts.month = "numeric"; opts.day = "numeric"; }
    }
    return new Intl.DateTimeFormat(loc, { timeZone: chartTz(lang, range), ...opts }).format(d);
  };

  function drawChart(data: any) {
    ensureChart();
    if (!chart || !candleSeries) return;
    // 레인지(봉 단위) 변경 시 가격 스케일 autoScale 재활성화 — 사용자가 수동으로
    // 가격축을 줌/드래그해 autoScale이 꺼진 상태라도 새 데이터에 맞춰 세로 리핏.
    // (동일 레인지 60초 자동갱신에선 사용자 줌을 존중해 건드리지 않음)
    if (data.range !== lastRange) { candleSeries.priceScale().applyOptions({ autoScale: true }); lastRange = data.range; }
    applyTheme();
    hideTip();
    setChartMsg("");

    const rawPts: any[] = data.points || [];
    if (rawPts.length < 2) { clearChart(t("dlg.noChartData")); return; }

    // lightweight-charts 요구: time 정렬 + 고유 — 중복/미정렬 정리
    const byT = new Map<number, any>();
    for (const p of rawPts) byT.set(p.t, p);
    const pts = [...byT.values()].sort((a, b) => a.t - b.t);

    const isMin = data.range === "min";
    chart.timeScale().applyOptions({ timeVisible: isMin, secondsVisible: false });
    chart.applyOptions({ timeScale: { tickMarkFormatter: axisTickFormatter(data.range) } });

    const TIP_OPT: Record<string, Intl.DateTimeFormatOptions> = {
      min: { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false },
      day: { year: "numeric", month: "numeric", day: "numeric" },
      week: { year: "numeric", month: "numeric", day: "numeric" },
      month: { year: "numeric", month: "numeric" },
      year: { year: "numeric", month: "numeric" },
    };
    currentTipFmt = new Intl.DateTimeFormat(loc, { timeZone: chartTz(lang, data.range), ...(TIP_OPT[data.range] || TIP_OPT.day) });

    const minPrice = Math.min(...pts.map((p: any) => p.l != null ? p.l : p.c));
    candleSeries.applyOptions({ priceFormat: { type: "custom", formatter: fmtPrice, minMove: minPrice < 1 ? 0.001 : 0.01 } });

    candleSeries.setData(pts.map((p: any) => ({
      time: p.t as UTCTimestamp,
      open: p.o != null ? p.o : p.c,
      high: p.h != null ? p.h : Math.max(p.o != null ? p.o : p.c, p.c),
      low: p.l != null ? p.l : Math.min(p.o != null ? p.o : p.c, p.c),
      close: p.c,
    })));
    volSeries!.setData(pts.filter((p: any) => p.v).map((p: any) => ({ time: p.t as UTCTimestamp, value: p.v, color: cssVar("--bar") })));

    // 지표 선은 캔들 봉 시각에만 둔다 (#215) — 서버 지표는 계산용 앞 구간(일봉이면 반년)까지 와서, 그대로 넣으면
    // 그 시각들이 시간축 칸으로 끼어 캔들이 오른쪽으로 밀리고 빈 왼쪽에 지표 선만 남았다
    const candleTimes = new Set(pts.map((p: any) => p.t as number));
    const toLine = (key: string) => {
      if (!data.overlays) return [];
      const m = new Map<number, any>();
      for (const o of data.overlays) if (o[key] != null && candleTimes.has(o.t)) m.set(o.t, o);
      return [...m.values()].sort((a, b) => a.t - b.t).map((o: any) => ({ time: o.t as UTCTimestamp, value: o[key] }));
    };
    ma20Series!.setData(toLine("s20"));
    ma50Series!.setData(toLine("s50"));
    bbUpSeries!.setData(toLine("bu"));
    bbLowSeries!.setData(toLine("bl"));

    const baseline = isMin && data.prev_close ? data.prev_close : pts[0].c;
    if (baselineLine) { candleSeries.removePriceLine(baselineLine); baselineLine = null; }
    baselineLine = candleSeries.createPriceLine({
      price: baseline, color: cssVar("--ink-3"), lineStyle: LineStyle.Dashed, lineWidth: 1,
      axisLabelVisible: true, title: isMin && data.prev_close ? t("chart.prevClose") : t("chart.periodOpen"),
    });
    lastChartData = data;

    // 이슈 #48: 분봉(min) 일 때만 미국 프리/애프터마켓 세션 음영
    if (isMin && pts.length) {
      sessionBands?.setSessions(computeIntradaySessions(pts[0].t, pts[pts.length - 1].t));
    } else {
      sessionBands?.setSessions([]);
    }
    // 이슈 #57: RSI/MACD 다이버전스 마커
    const up = cssVar("--up"), down = cssVar("--down");
    const ptsForDiv = pts.map((p: any) => ({ t: p.t, o: p.o ?? p.c, h: p.h ?? p.c, l: p.l ?? p.c, c: p.c, v: p.v ?? null }));
    const divs = computeDivergences(ptsForDiv);
    const markers: SeriesMarker<any>[] = divs.map((d) => ({
      time: d.t as UTCTimestamp,
      position: d.type === "bull" ? "belowBar" : "aboveBar",
      shape: d.type === "bull" ? "arrowUp" : "arrowDown",
      color: d.type === "bull" ? up : down,   // 한국식: 강세=적, 약세=청
    }));
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    divMarkers?.setMarkers(showDiv() ? markers : []);

    drawMentions();
    chart.timeScale().fitContent();

    const highs = pts.map((p: any) => p.h != null ? p.h : p.c);
    const lows = pts.map((p: any) => p.l != null ? p.l : p.c);
    const rangeHi = Math.max(...highs), rangeLo = Math.min(...lows);
    const span = `${currentTipFmt.format(new Date(pts[0].t * 1000))} ~ ${currentTipFmt.format(new Date(pts[pts.length - 1].t * 1000))}`;
    const candle = (RANGES as readonly string[]).includes(data.range) ? t(`candle.${data.range as typeof RANGES[number]}`) : "";
    setChartMeta(
      t("chart.meta", { candle, span, hi: fmtPrice(rangeHi), lo: fmtPrice(rangeLo) }) +
      (isMin && data.prev_close ? t("chart.metaPrev", { p: fmtPrice(data.prev_close) }) : t("chart.metaStart")) +
      t("chart.metaKst", { tz: tzLabel(lang) })
    );
  }

  // ── 레딧 언급 겹침 (#187) ──
  /** 언급 오버레이 눈금 id (#217) — "left"/"right" 가 아니면 숨은 오버레이 눈금이다 */
  const MEN_SCALE = "men";
  /** 보관소 추정선 불투명도 (감사 D1) */
  const EST_ALPHA = 0.7; // 0.4 는 dev 에서 거의 안 보였다(ACHR·GME 일봉) — 실측(진한 실선)보다 약하되 분명히
  const boundaryStyle = () => ({ line: cssVar("--ink-3"), text: cssVar("--ink-2"), bg: cssVar("--card") });
  /** 평소·×3 기준선 색을 옅게 — #rrggbb(aa) 의 알파에 0.55 를 곱한다 */
  const faint = (c: string) => withAlpha(c, 0.55);

  function clearMentions() {
    menMSeries?.setData([]); menBSeries?.setData([]); menKSeries?.setData([]); menESeries?.setData([]);
    menBoundary?.set(null);
    mentionByTime = new Map(); estByTime = new Map();
    setMenDrawn(false); setMenSwitch(false); setMenEstDrawn(false);
  }

  /** 지금 차트 봉에 언급 선을 맞춰 그린다. 봉·언급 둘 중 하나라도 없으면 비운다. */
  function drawMentions() {
    if (!chart || !menMSeries) return;
    const data = lastChartData;
    const mine = mentionData && mentionData.ticker === dlgTicker() ? mentionData : null;
    const md = mine?.data ?? null;
    clearMentions();
    setMentionTip("");
    if (!showMention()) { setMentionNote(""); return; }
    if (mine?.err) { setMentionNote(t("men.failed")); return; }
    if (!md) { setMentionNote(""); return; }
    if ((!md.t.length || md.m.every(v => v == null)) && !md.est?.t.length) { setMentionNote(t("men.none")); return; }
    if (!data?.points?.length) { setMentionNote(""); return; }
    const barTimes = data.points.map((p: any) => p.t as number);
    const pts = alignMentions(md, barTimes, data.range);
    const vals = pts.filter((p): p is OverlayPoint => "m" in p);
    // 보관소 추정 (#199): 이력 시작 전 봉 — 실측과 합쳐 10봉 기준을 본다
    const estPts = alignEstimate(md.est, barTimes, data.range);
    const estVals = estPts.filter((p): p is OverlayPoint => "m" in p);
    const fmtMd = (sec: number) => new Intl.DateTimeFormat(loc, { timeZone: displayTz(lang), month: "numeric", day: "numeric" }).format(new Date(sec * 1000));
    const since = md.since != null ? fmtMd(md.since) : "";
    if (!overlayReadable(data.range, vals.length + estVals.length)) {
      // 일·주·월·년에서 몇 봉뿐이면 선이 잡음처럼 읽힌다 — 그리지 않고 5분봉을 권한다. 이력이 쌓이면 저절로 그려진다.
      const coarse = data.range !== "min";
      setMentionNote(coarse
        ? t("men.coarse", { since: md.est?.t.length ? fmtMd(md.est.t[0]) : since, n: vals.length + estVals.length, min: data.range === "month" ? OVERLAY_MIN_BARS_MONTH : OVERLAY_MIN_BARS })
        : t("men.gap", { since }));
      setMenSwitch(coarse);
      return;
    }
    // 공백 칸은 lightweight-charts 가 앞뒤를 이어 버리므로 toLineData 가 공백 앞 점을 투명하게 해 끊는다
    // 5분봉은 정시 값이 다음 정시까지 이어지는 계단 — 값이 바뀐 시각의 봉에서 꺾인다 (#215)
    const steps = data.range === "min";
    const line = (f: (p: OverlayPoint) => number | null) =>
      toLineData(pts, f, { steps }).map(d => ({ ...d, time: d.time as UTCTimestamp }));
    const lineType = steps ? LineType.WithSteps : LineType.Simple;
    for (const sr of [menMSeries, menBSeries, menKSeries]) sr?.applyOptions({ lineType });
    menMSeries.setData(line(p => p.m));
    menBSeries!.setData(line(p => p.b));
    menKSeries!.setData(line(p => p.k));
    mentionByTime = new Map(vals.map(p => [p.time, p]));
    if (estVals.length && md.est) {
      menESeries!.setData(toLineData(estPts, p => p.m).map(d => ({ ...d, time: d.time as UTCTimestamp })));
      estByTime = new Map(estVals.map(p => [p.time, p.m]));
      // 경계: 실측 첫 봉에 세로선 — 그 왼쪽 옅은 점선은 보관소 추정
      if (vals.length) menBoundary?.set(vals[0].time, t("chart.boundary"));
      setMenEstDrawn(true);
    }
    setMenDrawn(true);
    const estNote = estVals.length && md.est
      ? t("men.estNote", { until: fmtMd(md.est.until) })
        + (md.est.complete === false ? t("men.estPartial") : "")
      : "";
    if (estVals.length && md.est) setMentionTip(t("men.estTip", { until: fmtMd(md.est.until), ratio: md.est.ratio.toFixed(2), corr: md.est.corr.toFixed(2) }));
    setMentionNote((data.range === "min" ? t("men.since", { since }) : t("men.sinceClose", { since })) + estNote);
  }

  /** 언급 이력 조회. 같은 종목을 다시 받을 때(주기 갱신)는 받는 동안 기존 선을 그대로 둔다. */
  async function loadMentions(ticker: string) {
    const seq = ++mentionSeq;
    if (mentionData?.ticker !== ticker) mentionData = null;
    try {
      const res = await fetch(`/api/mention-series?ticker=${encodeURIComponent(ticker)}`);
      const d = await res.json();
      if (seq !== mentionSeq) return;
      if (!res.ok) throw new Error(d.error || res.status);
      mentionData = { ticker, data: d, err: false, at: Date.now() };
      if (redditFallbackTicker === ticker && dlgTicker() === ticker) setDlgRedditInfo(redditNowText(d));
      // 보관소 추정이 있으면 그 시작을 이력 시작으로 본다 — 일봉에서도 선이 보인다 (#199)
      const first = d.est?.t?.[0] ?? d.since;
      if (first != null) mentionSince = first;
    } catch {
      if (seq !== mentionSeq) return;
      // 갱신 실패면 받아 둔 이력을 그대로 쓴다. 처음부터 실패한 경우만 오류로 표시
      if (mentionData?.ticker === ticker && mentionData.data) { mentionData.at = Date.now(); return; }
      mentionData = { ticker, data: null, err: true, at: Date.now() };
      if (redditFallbackTicker === ticker && dlgTicker() === ticker) setDlgRedditInfo(t("dlg.notInTop"));
      // 자동 범위 보정 대상은 남겨 둔다 — 주기 재시도가 성공하면 그때 보정한다
      drawMentions();
      return;
    }
    // 신호 탭에서 자동으로 고른 범위를 실제 이력 길이로 보정 (사용자가 범위를 고르지 않았을 때만).
    // 성공한 응답에서만 — 실패로 대상을 지우면 재시도가 성공해도 보정하지 못한다
    if (autoRangeTicker === ticker && dlgTicker() === ticker) {
      autoRangeTicker = null;
      const want = signalDetailRange(mentionSince, Date.now() / 1000);
      if (want !== dlgRange()) { setDlgRange(want); loadDetail(); return; }
    }
    drawMentions();
  }

  // ── 상세 모달 ──
  /** 상세 '레딧 지금'을 언급 이력으로 채울 종목 (B1) — 맥락·목록 행 없이 연 경우만 */
  let redditFallbackTicker: string | null = null;
  const redditNowText = (s: MentionSeriesData & { rank?: number | null }) => {
    const r = latestReddit(s);
    if (!r) return t("dlg.notInTop");
    return t("dlg.redditFromMap", { at: `${timeLabel(r.ts, lang).hm} ${tzLabel(lang)}`, m: r.m, b: r.b.toFixed(1), ratio: r.ratio.toFixed(1) })
      + (r.rank != null ? t("map.redditRank", { n: r.rank }) : "");
  };
  /** 신호에서 연 상세가 보일 레딧·가격 문맥 — 목록 탭($5 필터)에 없는 종목도 있다. */
  interface DetailCtx { reddit: string; price: number | null; session: PriceSession | null; regular: number | null; }
  /**
   * 지도에서 연 상세 — 언급 숫자는 지도와 같은 시각(정시 이력)으로 맞추고, 단계·가격은 신호 행에서.
   * 신호 행(90초 갱신)의 언급을 쓰면 지도에서 본 숫자와 어긋나 보인다.
   */
  const openFromMap = (p: MapPick, inf: MapSigInfo | null) => {
    const row = sigRows().find(r => r.ticker === p.ticker);
    const reddit = p.m != null && p.b != null && p.ratio != null
      ? t("dlg.redditFromMap", { at: p.at, m: p.m, b: p.b.toFixed(1), ratio: p.ratio.toFixed(1) })
        + (p.rank != null ? t("map.redditRank", { n: p.rank }) : "")
        + (row ? t(p.now ? "dlg.stageNow" : "dlg.stageCurrent", { stage: stageName(lang, row.stage) }) : "")
      : t("dlg.notInTopAt");
    openDetail(p.ticker, (row?.name ?? inf?.name) ?? undefined,
      { reddit, price: row?.price ?? null, session: row?.price_session ?? null, regular: row?.regular_price ?? null },
      signalDetailRange(mentionSince, Date.now() / 1000), true);
  };
  /** 첫 화면 급증 칸 → 신호 탭에서 누른 것과 같은 상세 */
  const openFromBoard = (ticker: string) => {
    const x = sigRows().find(q => q.ticker === ticker);
    if (!x) return openDetail(ticker);
    openFromMap({ ticker, at: hmsLabel(Date.now() / 1000, lang).slice(0, 5), m: x.mentions, b: x.baseline, ratio: x.ratio, rank: x.rank, now: true }, null);
  };
  /** 장외가 표시: 상세 차트의 현재가는 정규장 가격이라, 신호의 장외가를 따로 밝힌다. */
  const [dlgExtPrice, setDlgExtPrice] = createSignal("");

  /** autoRange: 범위를 언급 이력 길이로 고른 경우(신호 탭) — 이력 길이를 받은 뒤 한 번 보정한다 */
  function openDetail(ticker: string, fallbackName?: string, ctx?: DetailCtx, range = "day", autoRange = false) {
    const d = rows().find(r => r.ticker === ticker) || null;
    redditFallbackTicker = null;
    track("ticker_open", ticker);
    setDlgTicker(ticker); setDlgRange(range);
    autoRangeTicker = autoRange ? ticker : null;
    setDlgName((d && d.name) || fallbackName || "");
    setDlgPrice(d && d.price != null ? fmtPrice(d.price) : "");
    // 장외 배지(#111)는 정규장 등락률이 없어도(spark 전일 종가 결손) 단독으로 보여 준다
    setDlgChgHtml((d && d.chg != null
      ? `<span class="pill ${d.chg > 0 ? "up" : d.chg < 0 ? "down" : "flat"}">${(d.chg > 0 ? "+" : "") + d.chg.toFixed(2)}%</span>`
      : "") + (d ? extChgHtml(d, lang) : ""));
    setDlgExtPrice(ctx && ctx.price != null && ctx.session && ctx.session !== "regular"
      ? t("dlg.extRef", { tag: sessionTag(lang, ctx.session), price: fmtPrice(ctx.price) }) : "");
    if (ctx) {
      setDlgRedditInfo(ctx.reddit);
      if (!d && ctx.regular != null) setDlgPrice(fmtPrice(ctx.regular));
    } else if (d) {
      const mv = rankMove(d);
      setDlgRedditInfo(t("dlg.reddit", { m: d.mentions, up: d.upvotes ?? "–", move: mv.txt }));
    } else {
      // 목록(가격 필터를 거친 것)에 없으면 상세 언급 이력의 마지막 정시 스냅샷으로 채운다 (B1) — 받기 전엔 '불러오는 중'
      redditFallbackTicker = ticker;
      setDlgRedditInfo(t("common.loading"));
    }
    setDlgSummary(""); setDlgIndicators([]); setDlgSignals([]);
    setBidAskPct(null);
    if (!detailOn()) listScroll = window.scrollY;
    pushDetailUrl(ticker);
    setDlgOpen(true);
    setDetailOn(true);
    sfx?.play("click");
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "auto" });
    clearChart();
    setMentionNote("");
    loadDetail();
    loadMentions(ticker);
    loadPosts(ticker);
    // 펀더멘털(SEC EDGAR)·공매도(FINRA)·내부자 매매(Yahoo)는 주식 전용 개념 — 크립토 티커는 조회하지 않음
    if (!isCryptoTicker(ticker)) {
      loadFundamentals(ticker);
      loadShort(ticker);
      // 내부자 매매는 SEC Form 4 기반 — 미국 상장 주식만
      if (isUSStockTicker(ticker)) loadInsider(ticker);
    }
  }

  function closeDetail() {
    setDlgTicker(""); dlgSeq++; mentionSeq++; mentionData = null; autoRangeTicker = null;
    clearTimeout(dlgTimer!); dlgTimer = null;
    lastChartData = null;
    hideTip();
    if (detailOn()) leaveDetailUrl();
    setDlgOpen(false);
    setDetailOn(false);
  }

  /** 사람이 누른 차트 기간 — 자동 보정과 구분해 이때만 센다 */
  function pickRange(range: string) {
    if (range !== dlgRange()) track("range", range);
    autoRangeTicker = null;
    setDlgRange(range);
    loadDetail();
  }

  async function loadDetail() {
    const ticker = dlgTicker(), range = dlgRange(), seq = ++dlgSeq;
    clearTimeout(dlgTimer!);
    setDlgStatus(t("dlg.chartLoading"));
    setChartDim(true);
    try {
      const res = await fetch(`/api/detail?ticker=${encodeURIComponent(ticker)}&range=${range}`);
      const data = await res.json();
      if (seq !== dlgSeq) return;
      if (!res.ok) throw new Error(errText(lang, data.error, res.status));
      setDlgName(prev => prev || data.name || "");
      if (data.price != null) {
        setDlgPrice(fmtPrice(data.price));
        if (data.range === "min" && data.prev_close) {
          const chg = (data.price - data.prev_close) / data.prev_close * 100;
          // 60초 자동 갱신마다 여기서 pill을 다시 만들므로 장외 배지(#111)도 함께 붙여야
          // openDetail이 붙여둔 배지가 지워지지 않는다
          const row = rows().find(r => r.ticker === ticker);
          setDlgChgHtml(`<span class="pill ${chg > 0 ? "up" : chg < 0 ? "down" : "flat"}">${(chg > 0 ? "+" : "") + chg.toFixed(2)}%</span>`
            + (row ? extChgHtml(row, lang) : ""));
        }
      }
      drawChart(data);
      // 열린 상세(5분봉 60초 갱신 등)에서도 새 정시 스냅샷을 반영 — 서버 캐시 주기마다 다시 받는다
      if (mentionData?.ticker === ticker && Date.now() - mentionData.at > MENTION_REFRESH_MS) loadMentions(ticker);
      renderAnalysis(data.analysis || {});
      setBidAskPct(data.buy_ratio_pct ?? null);
      setDlgStatus(t("dlg.updated", { t: fromKst(data.generated_at, lang), tz: tzLabel(lang), where: `${data.exchange || ""} ${data.currency || ""}`.trim() }) + (range === "min" ? t("dlg.autoRefresh") : ""));
      if (range === "min") dlgTimer = setTimeout(loadDetail, 60000);
    } catch (err: any) {
      if (seq !== dlgSeq) return;
      clearChart(t("dlg.noQuoteData"));
      setDlgStatus(fail(err));
    } finally {
      if (seq === dlgSeq) setChartDim(false);
    }
  }

  /** 서버 분석 문구는 키로도 온다 — 화면 언어로 다시 만든다. 키가 없는 옛 응답은 받은 문구 그대로. */
  const anText = (key: unknown, params: any, fallback: string) =>
    typeof key === "string" ? analysisText(lang, key as MsgKey, params) : fallback;
  function renderAnalysis(a: any) {
    setDlgSummary(anText(a.summary_key, undefined, a.summary || ""));
    const ind = a.indicators || {};
    setDlgIndicators([
      [t("ta.rsi"), ind.rsi14 != null ? ind.rsi14.toFixed(0) : "-"],
      [t("ta.macd"), a.macd ? anText(a.macd.key, a.macd.params, ind.macd_text || "-") : ind.macd_text || "-"],
      [t("ta.bb"), ind.bb_pctb != null ? ind.bb_pctb.toFixed(0) + "%" : "-"],
      [t("ta.sma20"), ind.sma20 != null ? fmtPrice(ind.sma20) : "-"],
      [t("ta.sma50"), ind.sma50 != null ? fmtPrice(ind.sma50) : "-"],
      [t("ta.range52"), ind.high52 != null ? `${fmtPrice(ind.high52)} / ${fmtPrice(ind.low52)}` : "-"],
      [t("ta.volRatio"), ind.vol_ratio != null ? t("ta.volRatioV", { v: ind.vol_ratio.toFixed(1) }) : "-"],
      [t("ta.volatility"), ind.volatility20 != null ? "±" + ind.volatility20.toFixed(1) + "%" : "-"],
    ]);
    setDlgSignals((a.signals || []).map((s: any) => ({
      tone: s.tone, label: anText(s.label_key, undefined, s.label), text: anText(s.key, s.params, s.text),
    })));
  }

  // ── 게시물/뉴스 ──
  async function loadPosts(ticker: string) {
    setRedditPosts([]); setRedditEmpty(t("common.loading")); setRedditInfo(null);
    setNewsPosts([]); setNewsEmpty(t("common.loading"));
    setStSent(null); setStEmpty(""); setStEnabled(false);
    try {
      const res = await fetch(`/api/posts?ticker=${encodeURIComponent(ticker)}`);
      const data = await res.json();
      if (dlgTicker() !== ticker) return;
      if (!res.ok) throw new Error(errText(lang, data.error, res.status));
      setRedditPosts(data.reddit || []);
      const info = data.reddit_error ? null : redditPanel(lang, data.reddit_health);
      setRedditInfo(info);
      setRedditEmpty(info ? info.empty : t("posts.redditFailed"));
      setNewsPosts(data.news || []);
      setNewsEmpty(data.news_error ? t("posts.newsFailed") : t("posts.newsNone"));
      setStSent(data.stocktwits || null);
      setStEnabled(!!data.st_enabled);
      setStEmpty(data.st_error ? t("st.failed") : (data.stocktwits ? "" : t("st.none")));
    } catch (err: any) {
      if (dlgTicker() !== ticker) return;
      setRedditPosts([]); setRedditEmpty(fail(err));
      setNewsPosts([]); setNewsEmpty(fail(err));
      setStSent(null); setStEmpty(fail(err));
    }
  }

  // ── SEC 펀더멘털(공시·재무) ── loadPosts 와 동일 패턴. EDGAR 장애는 독립.
  async function loadFundamentals(ticker: string) {
    setFund(null); setFundError(""); setFundLoading(true);
    try {
      const res = await fetch(`/api/fundamentals?ticker=${encodeURIComponent(ticker)}`);
      const data = await res.json();
      if (dlgTicker() !== ticker) return;
      if (!res.ok) throw new Error(errText(lang, data.error, res.status));
      setFund(data.data || null);
      // 부분 실패 문구(EDGAR 오류)는 서버 문구 — 영어 화면에선 일반 문구로
      setFundError(data.error ? (lang === "ko" ? data.error : t("common.loadFailed")) : "");
    } catch (err: any) {
      if (dlgTicker() !== ticker) return;
      setFund(null);
      setFundError(fail(err));
    } finally {
      if (dlgTicker() === ticker) setFundLoading(false);
    }
  }

  // ── 공매도 현황 ── loadFundamentals 와 동일 패턴. 실패해도 다른 패널 영향 없음.
  async function loadShort(ticker: string) {
    setShortD(null); setShortLoading(true);
    try {
      const res = await fetch(`/api/short?ticker=${encodeURIComponent(ticker)}`);
      const data = await res.json();
      if (dlgTicker() !== ticker) return;
      if (!res.ok) throw new Error(data.error || res.status);
      setShortD(data);
    } catch {
      if (dlgTicker() !== ticker) return;
      setShortD({ interest: null, daily: null, error: t("common.loadFailed") });
    } finally {
      if (dlgTicker() === ticker) setShortLoading(false);
    }
  }

  // ── 내부자 매매 (#91) ── 실패해도 다른 패널 영향 없음.
  // 같은 티커를 다시 열어도 이전 응답이 덮지 않도록 요청 순번으로 최신 요청만 반영하고,
  // 네트워크가 멈춰도 로딩이 끝나도록 15초 타임아웃을 건다.
  let insiderSeq = 0;
  async function loadInsider(ticker: string) {
    const seq = ++insiderSeq;
    setInsiderD(null); setInsiderLoading(true);
    try {
      const res = await fetch(`/api/insider?ticker=${encodeURIComponent(ticker)}`, { signal: AbortSignal.timeout(15000) });
      const data = await res.json();
      if (seq !== insiderSeq) return;
      if (!res.ok) throw new Error(data.error || res.status);
      setInsiderD(data);
    } catch {
      if (seq !== insiderSeq) return;
      setInsiderD({ activity: null, transactions: [], error: t("common.loadFailed") });
    } finally {
      if (seq === insiderSeq) setInsiderLoading(false);
    }
  }


  /** 잔고 보고 기준일 epoch sec → "MM/DD" (UTC — Yahoo 가 자정 UTC 로 준다) */
  const siAsOf = () => {
    const sec = shortD()?.interest?.date_short_interest;
    if (sec == null) return null;
    const d = new Date(sec * 1000);
    return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
  };
  /** 전월 대비 잔고 증감 화살표 — 비교 불가면 빈 문자열 */
  const siTrend = () => {
    const si = shortD()?.interest;
    if (!si || si.shares_short == null || si.shares_short_prior == null) return "";
    return si.shares_short > si.shares_short_prior ? " ▲" : si.shares_short < si.shares_short_prior ? " ▼" : "";
  };
  /** FINRA 파일 날짜 "YYYYMMDD" → "MM/DD" */
  const finraMMDD = (d: string) => `${d.slice(4, 6)}/${d.slice(6, 8)}`;

  // ── 검색 ──
  async function runSearch(q: string) {
    const seq = ++searchSeq;
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (seq !== searchSeq || searchInput().trim() !== q) return;
      if (!res.ok) throw new Error(errText(lang, data.error, res.status));
      if (!data.items.length) {
        setSearchItems([]);
        setSearchEmpty(t("search.empty"));
      } else {
        setSearchItems(data.items);
        setSearchEmpty("");
      }
      setSearchDrop(true);
    } catch (err: any) {
      if (seq !== searchSeq) return;
      setSearchItems([]);
      setSearchEmpty(t("search.failed", { msg: errText(lang, err?.message) }));
      setSearchDrop(true);
    }
  }

  function onSearchInput(e: Event) {
    const val = (e.currentTarget as HTMLInputElement).value;
    setSearchInput(val);
    clearTimeout(searchTimer!);
    const q = val.trim();
    if (!q) { setSearchDrop(false); return; }
    searchTimer = setTimeout(() => runSearch(q), 300);
  }

  async function onSearchKeydown(e: KeyboardEvent) {
    if (e.key === "Enter") {
      const items = searchItems();
      if (items.length) {
        pickSearch(items[0].ticker, items[0].name || "");
        return;
      }
      const q = searchInput().trim();
      if (!q) return;
      if (searchDrop() && searchEmpty()) return;
      clearTimeout(searchTimer!);
      await runSearch(q);
      const after = searchItems();
      if (after.length) pickSearch(after[0].ticker, after[0].name || "");
    } else if (e.key === "Escape") {
      setSearchDrop(false);
    }
  }

  function pickSearch(ticker: string, name: string) {
    setSearchDrop(false);
    setSearchInput("");
    openDetail(ticker, name);
  }

  // ── Changelog ──
  let clLoaded = false;
  function openChangelog() {
    setClOpen(true);
    document.body.classList.add("modal-open");
    if (!clLoaded) loadChangelog();
  }
  function closeChangelog() {
    setClOpen(false);
    document.body.classList.remove("modal-open");
  }
  function loadChangelog() {
    const escMap: Record<string, string> = {"<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;"};
    const esc = (s: string) => String(s||"").replace(/[<>&"']/g, c => escMap[c] ?? c);
    setClHtml(`<div class="cl-loading">${esc(t("common.loading"))}</div>`);
    fetch("/api/changelog").then(r => {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    }).then(releases => {
      if (!Array.isArray(releases) || releases.length === 0) {
        setClHtml(`<div class="cl-loading">${esc(t("cl.empty"))}</div>`);
        clLoaded = true;
        return;
      }
      setClHtml(releases.map((r: any) => {
        const date = r.publishedAt ? new Date(r.publishedAt).toLocaleDateString(loc) : "";
        const safeBody = esc(r.body || "");
        const safeTag = esc(r.tag || r.name);
        return `<div class="cl-release">
          <div class="cl-release-head">${safeTag}<span class="cl-release-date">${date}</span></div>
          <div class="cl-release-body">${safeBody || esc(t("cl.noNotes"))}</div>
        </div>`;
      }).join(""));
      clLoaded = true;
    }).catch(() => {
      setClHtml(`<div class="cl-error">${esc(t("cl.failed"))}</div>`);
    });
  }


  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (document.querySelector(".help-pop:popover-open")) return; // 도움말만 닫는다(브라우저 기본 동작)
      if (fltOpen()) setFltOpen(false);
      else if (detailOn()) closeDetail();
      else if (clOpen()) closeChangelog();
    }
  }

  function onDocClick(e: Event) {
    if (!(e.target as HTMLElement).closest(".search")) setSearchDrop(false);
  }


  // ── 생명주기 ──
  // 상세를 보는 동안 창 제목에 종목 — 링크를 북마크하거나 탭을 여러 개 열 때 구분된다
  let titleBase = "";
  const [titleReady, setTitleReady] = createSignal(false);
  createEffect(() => { if (titleReady()) document.title = detailOn() && dlgTicker() ? `${dlgTicker()} · raddit` : titleBase; });

  onMount(() => {
    try {
      const saved = localStorage.getItem("raddit-view");
      if (saved === "grid" || saved === "signals") setViewMode(saved);
      // 예전 ⚡ 급등·🔥 Hype 탭 저장값은 신호 탭으로 옮긴다 (#128, D12)
      else if (saved === "alerts" || saved === "hype") switchView("signals");
    } catch {}
    load();
    sfx = new Sfx();
    setSoundOn(sfx.on);
    const wake = () => sfx?.wake();
    addEventListener("pointerdown", wake, { passive: true });
    addEventListener("keydown", wake);
    const tickClock = () => setClock(hmsLabel(Date.now() / 1000, lang));
    tickClock();
    const clockId = setInterval(tickClock, 1000);
    onCleanup(() => { clearInterval(clockId); removeEventListener("pointerdown", wake); removeEventListener("keydown", wake); });
    fetch("/api/version").then(r => r.json()).then(d => { if (d.version) setVersion(`v${d.version}`); }).catch(() => {});
    fetch("/api/stars").then(r => r.json()).then(d => { if (d.stars != null) setStarCount(d.stars); }).catch(() => {});
    document.addEventListener("keydown", onKeydown);
    document.addEventListener("click", onDocClick);
    addEventListener("popstate", onPopState);
    const linked = tickerFromUrl(location.href);
    if (linked) openDetail(linked);
    const pageTitle = document.title;
    onCleanup(() => { removeEventListener("popstate", onPopState); });
    titleBase = pageTitle; setTitleReady(true);
    if (typeof window !== "undefined" && window.matchMedia) {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mqListener = () => { applyTheme(); if (lastChartData) drawChart(lastChartData); };
      mq.addEventListener("change", mqListener);
    }
  });

  onCleanup(() => {
    if (typeof document !== "undefined") {
      document.removeEventListener("keydown", onKeydown);
      document.removeEventListener("click", onDocClick);
    }
    if (typeof window !== "undefined" && window.matchMedia && mqListener) {
      window.matchMedia("(prefers-color-scheme: dark)").removeEventListener("change", mqListener);
    }
    destroyChart();
    // 스크리너 그리드 미니 차트 정리 (페이지 언마운트 시). 뷰 전환으로 분리된
    // 카드는 새 그리드 렌더링 시 재마운트되므로 v1에선 전환 중 누수를 허용.
    for (const el of miniChartEls) { const c = (el as any)._cleanup; if (c) c(); }
    miniChartEls = [];
    if (dlgTimer) clearTimeout(dlgTimer);
    if (searchTimer) clearTimeout(searchTimer);
  });

  // range 변경 시 reload — openDetail/open 안에서만
  // W2 수정: onClick의 loadDetail과 중복을 피하기 위해 effect는 사용하지 않음

  // ── 요약 숫자 띠 (#211) ──
  const hero = createMemo(() => {
    const r = rows();
    const tot = mentionTotals(r);
    const tracked = tot.tracked;
    const gauge = gaugeValue(tot.now, tot.prev);
    let climb: { d: number; row: Row } | null = null;
    for (const x of r) {
      if (!x.rank_24h_ago || x.rank == null) continue;
      const d = x.rank_24h_ago - x.rank;
      if (!climb || d > climb.d) climb = { d, row: x };
    }
    const sig = sigRows().filter(x => x.level === "strong" || x.level === "surge").length;
    return { tracked, climb, sig, gauge, now: tot.now, prev: tot.prev };
  });

  // ── 급증 토스트 (#211): 종목이 ×3 구역에 막 들어오면 위에서 잠깐 내려온다 ──
  const [toastTk, setToastTk] = createSignal<{ tks: string[]; id: number } | null>(null);
  let toastT: ReturnType<typeof setTimeout> | undefined;
  const onSurge = (tks: string[]) => {
    if (!tks.length) return;
    setToastTk({ tks, id: Date.now() });
    clearTimeout(toastT);
    toastT = setTimeout(() => setToastTk(null), 2800);
  };
  onCleanup(() => clearTimeout(toastT));
  const moon = () => (
    <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M6 1a7 7 0 1 0 9 9A6 6 0 0 1 6 1z" /></svg>
  );
  /** 장외 세션 배지 — 정규장·휴장이 아니면 "가격은 참고용"을 밝힌다 */
  const SessionBadge = (): JSX.Element => (
    <Show when={sigSession() && sigSession() !== "regular" && sigSession() !== "closed"}>
      <span class="ovn">{moon()}{sessionLabel(sigSession()!)}</span>
    </Show>
  );

  // ── FLIP: 표 순서가 바뀌면 행이 새 자리로 미끄러진다 (#211) ──
  let listRef: HTMLDivElement | undefined;
  let flipBefore = new Map<string, number>();
  let flipReady = false;
  createComputed(() => { sortedRows(); viewMode(); flipBefore = flipReady ? flipCapture(listRef) : new Map(); });
  createEffect(() => {
    sortedRows();
    if (!flipReady) { if (sortedRows().length) flipReady = true; return; }
    flipPlay(listRef, flipBefore);
  });
  /** 첫 표시 때만 행이 차례로 들어온다 — 새로고침마다 다시 하면 FLIP 과 겹친다 */
  const [firstRows, setFirstRows] = createSignal(true);
  createEffect(() => { if (sortedRows().length && firstRows()) setTimeout(() => setFirstRows(false), 1200); });
  // 새로고침으로 숫자가 바뀌면 작은 틱
  let lastTracked = -1;
  createEffect(() => { const v = hero().tracked; if (lastTracked >= 0 && v !== lastTracked) sfx?.play("tick"); lastTracked = v; });

  const fmtSigned = (v: number) => (v > 0 ? "+" : "") + v.toFixed(1) + "%";

  const signalsHelp = () => (
    <Help label={t("help.signals.label")} title={t("help.signals.title")}
      lines={[t("help.signals.now"), t("help.signals.usual"), t("help.signals.ratio"), t("help.signals.not")]} />
  );

  // ── 렌더 ──
  return (
    <>
      <div class="toast" classList={{ show: !!toastTk() }} role="status" aria-live="polite">
        <Show when={toastTk()}>{(tt) => (
          <>
            <b>{t("toast.title")}</b>
            <span>{tt().tks.slice(0, 3).join(" · ")}</span>
            <small>{t("toast.note")}</small>
          </>
        )}</Show>
      </div>
      <main class="wrap">
        <header class="hd ent">
          <h1 class="logo">
            <span class="flame" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24"><path d="M12 2s5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 1-3s0 2 2 2c0-4 2-9 2-9z" /></svg></span>
            <span>raddit<small>{t("hd.tag")}</small></span>
            <span class="sr"> — {marketVal() === "crypto" ? t("header.crypto") : t("header.stocks")}</span>
          </h1>
          <div class="meter card" role="img" aria-label={t("hd.gaugeAria", { n: fmtInt(lang, hero().tracked), scope: meterScope() })} title={t("hd.gaugeNote")}>
            <svg viewBox="0 0 118 66" aria-hidden="true">
              <defs><linearGradient id="hype-g"><stop offset="0" stop-color="var(--yel)" /><stop offset=".6" stop-color="var(--org)" /><stop offset="1" stop-color="var(--pink)" /></linearGradient></defs>
              <path d="M8 60a51 51 0 0 1 102 0" fill="none" stroke="var(--soft)" stroke-width="12" stroke-linecap="round" />
              <path class="arc" d="M8 60a51 51 0 0 1 102 0" fill="none" stroke="url(#hype-g)" stroke-width="12" stroke-linecap="round" stroke-dasharray="160" style={{ "stroke-dashoffset": (160 * (1 - hero().gauge)).toFixed(1) }} />
              <g class="needle" style={{ transform: `rotate(${gaugeDeg(hero().gauge).toFixed(1)}deg)` }}>
                <line x1="59" y1="60" x2="59" y2="16" stroke="var(--ink)" stroke-width="4" stroke-linecap="round" />
                <circle cx="59" cy="60" r="6" fill="var(--ink)" />
              </g>
            </svg>
            <div class="mt">
              <div class="lbl">{altSrc() ? `${t("src.today")} · Tradestie` : t("hero.tracked", { scope: meterScope() })}</div>
              <div class="val"><Roll v={rows().length ? fmtInt(lang, hero().tracked) : "–"} /></div>
              <div class="lbl">{t("hd.scanned", { n: scanned() ? fmtInt(lang, tiles().scanned) : "–" })}</div>
            </div>
          </div>
          <div class="ctl">
            <span class="ovb" classList={{ loading: loading() }} title={sigSession() && sigSession() !== "regular" && sigSession() !== "closed" ? sessionLabel(sigSession()!) : undefined}>
              <Show when={sigSession() && sigSession() !== "regular" && sigSession() !== "closed"}>{moon()}<span>{sessionTag(lang, sigSession() as PriceSession)}</span><span aria-hidden="true">·</span></Show>
              <span class="live-l">{clock()} {tzLabel(lang)}</span>
            </span>
            <span class="ver-badge" role="button" tabindex="0"
              onClick={openChangelog}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openChangelog(); } }}
              title={t("header.changelog")}>{version()}</span>
            <a class="gh-badge" href="https://github.com/qkrehgus714/raddit" target="_blank" rel="noopener noreferrer" title={t("header.github")} aria-label={t("header.github")}>
              <svg class="gh-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.012 8.012 0 0016 8c0-4.42-3.58-8-8-8z" /></svg>
              <Show when={starCount() != null}><span class="gh-stars">★ {starCount()}</span></Show>
            </a>
            <LangToggle lang={lang} label={t("header.lang")} />
            <button type="button" class="snd" aria-pressed={soundOn()} aria-label={soundOn() ? t("sound.on") : t("sound.off")} onClick={toggleSound}>
              <Show when={soundOn()} fallback={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4z" /><path d="m22 9-6 6M16 9l6 6" /></svg>
              }>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" /></svg>
              </Show>
              <span class="snd-l">{soundOn() ? t("sound.on") : t("sound.off")}</span>
            </button>
          </div>
        </header>

        <nav class="tabs ent" style={{ "--i": 1 }} role="tablist" aria-label={t("tab.nav")}>
          <button type="button" role="tab" aria-selected={activeTab() === "rank"} onClick={() => goTab("rank")}>{t("tab.rank")}</button>
          <button type="button" role="tab" aria-selected={activeTab() === "signals"} onClick={() => goTab("signals")}>
            {t("tab.signals")}<Show when={hero().sig > 0}><span class="n" aria-label={t("tab.sigCount", { n: hero().sig })}><Roll v={String(hero().sig)} /></span></Show>
          </button>
          <Show when={dlgOpen() && dlgTicker()}>
            <span class="tab-det">
              <button type="button" role="tab" aria-selected={activeTab() === "detail"} onClick={() => goTab("detail")}>{t("tab.detail", { tk: dlgTicker() })}</button>
              <button type="button" class="tab-x" aria-label={t("tab.closeDetail", { tk: dlgTicker() })} onClick={closeDetail}>×</button>
            </span>
          </Show>
          <span class="cycle" aria-hidden="true"><i classList={{ run: loading() || (sigLoading() && viewMode() === "signals") }} /></span>
        </nav>

        {/* 지금 급증 — 주식 순위 탭의 맨 위. 신호 탭에는 같은 내용의 지도가 있다 */}
        <Show when={activeTab() === "rank" && marketVal() === "stocks"}>
          <SurgeBoard lang={lang} rows={sigRows} mode={sigMode} sourceId={() => sigSrc()?.id ?? null}
            loading={() => !sigLoaded() && !sigErr()} failed={() => !!sigErr() && !sigRows().length}
            onOpen={openFromBoard} onMore={() => goTab("signals")} badge={SessionBadge} help={signalsHelp} num={Roll} />
        </Show>

        <Show when={srcNote()}>{(n) => (
          <p class="src-note" role="status">{n().text}<Show when={n().href}>{" "}<a href={n().href!} target="_blank" rel="noopener">Tradestie</a></Show></p>
        )}</Show>

        {/* 요약 한 줄 — 목록(필터 통과 종목) 기준이라 전체 종목을 그리는 신호 탭에서는 숨긴다 (점검 D5).
            "지금 신호" 수는 신호 탭 이름에 있다 (급증 칸 제목은 단어 티커를 뺀 수) */}
        <section hidden={activeTab() === "signals"} class="facts ent" style={{ "--i": 3 }} aria-label={t("hero.aria")}>
          <div class="fact">
            <span class="k">{t("tile.topMentioned", { scope: scopeText(lang, { market: marketVal(), maxPrice: tiles().maxPrice }) })}</span>
            <Show when={tiles().topClean} fallback={<b>–</b>}>{(c) => <b>{c().ticker} <Roll v={fmtInt(lang, c().mentions)} /></b>}</Show>
          </div>
          <div class="fact">
            <span class="k">{t("hero.climb")}</span>
            <b><Roll v={hero().climb && hero().climb!.d > 0 ? "+" + hero().climb!.d : "–"} /></b>
            <Show when={hero().climb && hero().climb!.d > 0}><span class="s">{t("hero.climbNote", { tk: hero().climb!.row.ticker, from: hero().climb!.row.rank_24h_ago, to: hero().climb!.row.rank })}</span></Show>
          </div>
          <div class="fact">
            <span class="k">{t("tile.topMover")}</span>
            <Show when={tiles().topMover} fallback={<b>–</b>}>
              {(mover) => (<>
                <b classList={{ up: mover().chg > 0, down: mover().chg < 0 }}><Roll v={fmtSigned(mover().chg)} /></b>
                <span class="s" title={mover().name || ""}>{mover().ticker} · {mover().price != null ? fmtPrice(mover().price) : "-"}</span>
              </>)}
            </Show>
          </div>
          <div class="fact">
            <span class="k">{t("tile.scanned")}</span>
            <b><Roll v={scanned() ? fmtInt(lang, tiles().scanned) : "–"} /></b>
            <span class="s">{t("hero.scannedNote", { n: tiles().rowsLen })} · {tiles().maxPrice > 0 && marketVal() === "stocks" ? t("tile.under", { p: tiles().maxPrice }) : t("tile.noPriceFilter")} · {t("tile.minMentions")}</span>
          </div>
        </section>

        {/* ── 언급 순위 ── */}
        <section hidden={activeTab() !== "rank"} aria-label={t("tab.rank")}>
          <div class="head">
            <div>
              <h2>{t("tab.rank")}</h2>
              <p class="sub">{marketVal() === "crypto" ? t("rank.subCrypto") : t("rank.sub")}<br />{boardTitle()} · {snapshot()}</p>
            </div>
            <span class="hint">{viewMode() === "grid" ? t("hint.grid") : t("hint.cards")}</span>
          </div>
          <div class="flt ent" style={{ "--i": 3 }}>
            {/* 휴대폰: 필터 다섯 개를 버튼 하나로 접고 아래 시트로 연다 — 검색칸은 밖에 둔다 (감사 D3) */}
            <button type="button" class="btn flt-btn" aria-expanded={fltOpen()} aria-controls="flt-sheet" onClick={() => setFltOpen((v) => !v)}>{fltLabel()}</button>
            <Show when={fltOpen()}><div class="flt-back" aria-hidden="true" onClick={() => setFltOpen(false)} /></Show>
            <div class="flt-sheet" id="flt-sheet" classList={{ open: fltOpen() }} role="group" aria-label={t("ctl.filters")}>
            <div class="flt-sheet-hd"><b>{t("ctl.filters")}</b><button type="button" class="btn" onClick={() => setFltOpen(false)}>{t("ctl.done")}</button></div>
            <label><span class="lab">{t("ctl.market")}</span>
              <select value={marketVal()} disabled={loading()} onChange={(e) => { if (e.currentTarget.value !== marketVal()) { sfx?.play("click"); toggleMarket(); } }}>
                <option value="stocks">{t("ctl.stocks")}</option>
                <option value="crypto">{t("ctl.crypto")}</option>
              </select>
            </label>
            <label><span class="lab">{t("ctl.subreddit")}</span>
              <Show when={marketVal() === "stocks"} fallback={
                <select value={filterVal()} onChange={(e) => { setFilterVal(e.currentTarget.value); load(); }}>
                  <option value="all-crypto">{t("ctl.allCrypto")}</option>
                  <For each={Object.entries(CRYPTO_FILTER_NAMES)}>{([v, label]) => (
                    <option value={v}>{label}</option>
                  )}</For>
                </select>
              }>
                <select value={filterVal()} onChange={(e) => { setFilterVal(e.currentTarget.value); load(); }}>
                  <option value="all-stocks" selected>{t("ctl.allStocks")}</option>
                  <option value="wallstreetbets">r/wallstreetbets</option>
                  <option value="pennystocks">r/pennystocks</option>
                  <option value="stocks">r/stocks</option>
                  <option value="investing">r/investing</option>
                  <option value="shortsqueeze">r/Shortsqueeze</option>
                </select>
              </Show>
            </label>
            <label><span class="lab">{t("ctl.priceFilter")}</span>
              <Show when={marketVal() === "stocks"} fallback={
                <select value={cryptoPriceVal()} onChange={(e) => { setCryptoPriceVal(e.currentTarget.value); load(); }}>
                  <option value="0" selected>{t("ctl.noFilter")}</option>
                  <option value="1">{t("ctl.under", { p: 1 })}</option>
                  <option value="0.01">{t("ctl.under", { p: "0.01" })}</option>
                </select>
              }>
                <select value={priceVal()} onChange={(e) => { setPriceVal(e.currentTarget.value); load(); }}>
                  <option value="5" selected>{t("ctl.under", { p: 5 })}</option>
                  <option value="1">{t("ctl.under", { p: 1 })}</option>
                  <option value="0">{t("ctl.noFilter")}</option>
                </select>
              </Show>
            </label>
            <label><span class="lab">{t("ctl.theme")}</span>
              <select value={themeVal()} onChange={(e) => setThemeVal(e.currentTarget.value)}>
                <option value="all">{t("ctl.themeAll")}</option>
                <For each={themeOptions()}>{(th) => (
                  <option value={th}>{themeLabel(lang, th)}</option>
                )}</For>
              </select>
            </label>
            <label class="sortc"><span class="lab">{t("sort.label")}</span>
              <span class="sortrow">
                <select value={sortKey()} onChange={(e) => { sfx?.play("click"); setSortKey(e.currentTarget.value); setSortDir(e.currentTarget.value === "ticker" || e.currentTarget.value === "rank" ? 1 : -1); }}>
                  <For each={SORT_KEYS}>{(k) => <option value={k} selected={k === sortKey()}>{t(`col.${k}`)}</option>}</For>
                </select>
                <button type="button" class="dir" aria-label={sortDir() === -1 ? t("sort.desc") : t("sort.asc")} title={sortDir() === -1 ? t("sort.desc") : t("sort.asc")}
                  onClick={() => { sfx?.play("click"); setSortDir(-sortDir()); }}>{sortDir() === -1 ? "↓" : "↑"}</button>
              </span>
            </label>
            </div>
            <div class="search">
              <input
                placeholder={t("ctl.search")}
                autocomplete="off" spellcheck={false} aria-label={t("ctl.searchLabel")}
                value={searchInput()}
                onInput={onSearchInput}
                onKeyDown={onSearchKeydown}
              />
              <Show when={searchDrop()}>
                <div class="search-drop">
                  <Show when={!searchItems().length && searchEmpty()} fallback={
                    <For each={searchItems()}>{(item) => (
                      <button type="button" onClick={() => pickSearch(item.ticker, item.name || "")}>
                        <span class="tk">{item.ticker}</span>
                        <span class="name">{item.name || ""}</span>
                        <span class="exch">{item.exchange || ""}</span>
                      </button>
                    )}</For>
                  }>
                    <div class="empty">{searchEmpty()}</div>
                  </Show>
                </div>
              </Show>
            </div>
            <button type="button" class="btn refresh" id="btn-refresh" disabled={loading()} onClick={() => { sfx?.play("click"); load(); }}>{t("ctl.refresh")}</button>
            <div class="seg" role="group" aria-label={t("ctl.viewMode")}>
              <button type="button" aria-pressed={viewMode() === "list"} onClick={() => { sfx?.play("click"); if (viewMode() !== "list") track("tab", "list"); switchView("list"); }}>{t("ctl.list")}</button>
              <button type="button" aria-pressed={viewMode() === "grid"} onClick={() => { sfx?.play("click"); if (viewMode() !== "grid") track("tab", "grid"); switchView("grid"); }}>{t("ctl.grid")}</button>
            </div>
            <span class="status" classList={{ error: statusError() }} role="status">{status()}</span>
          </div>

          <Show when={viewMode() === "list"}>
            {/* 열 머리 — 넓은 화면에서만. 누르면 그 열로 정렬(정렬 컨트롤과 같은 상태) */}
            <div class="lbh">
              <For each={[["rank"], ["ticker"], ["mentions", "move"], ["price", "chg"], ["upvotes", "bidask", "vol"]] as SortKey[][]}>{(keys) => (
                <div>
                  <For each={keys}>{(k, i) => (<>
                    <Show when={i() > 0}><span aria-hidden="true"> · </span></Show>
                    <button type="button" class="hs" classList={{ on: sortKey() === k }}
                      aria-pressed={sortKey() === k} onClick={() => { sfx?.play("click"); toggleSort(k); }}>
                      {t(`col.${k}`)}<span class="arrow">{sortKey() === k ? (sortDir() === -1 ? "▾" : "▴") : ""}</span>
                    </button>
                  </>)}</For>
                </div>
              )}</For>
            </div>
            <div class="rows" role="list" ref={listRef} classList={{ first: firstRows() }}>
              <Show when={sortedRows().length} fallback={
                <div class="empty">{loading() ? t("common.loading") : statusError() ? t("list.failed") : t("list.empty")}</div>
              }>
                <For each={sortedRows()}>{(d: Row) => {
                  const mv = rankMove(d);
                  const delta = d.mentions_24h_ago != null
                    ? (d.mentions - d.mentions_24h_ago >= 0 ? "+" : "") + (d.mentions - d.mentions_24h_ago)
                    : d.noPrev ? "" : t("list.newDelta");
                  const ext = extChgHtml(d, lang);
                  const k = `${marketVal()}:${d.ticker}`;
                  const thin = (d.bidAskTotal ?? 0) < 100;
                  return (
                    <div class="lb" role="listitem" data-ticker={d.ticker} data-k={d.ticker} tabindex="0"
                      aria-label={`${d.ticker} ${d.name || ""}`}
                      onClick={() => openDetail(d.ticker)}
                      onKeyDown={(e) => { if (e.key === "Enter") openDetail(d.ticker); }}
                    >
                      <div class="medal" classList={{ g1: d.rank === 1, g2: d.rank === 2, g3: d.rank === 3 }} title={t("col.rank")}><Roll v={String(d.rank)} k={k + ":r"} /></div>
                      <div class="who">
                        <b>{d.ticker}</b><span class="nm">{d.name || ""}</span>
                        <div class="chips">
                          <Show when={marketVal() === "stocks" && WORD_TICKERS.has(d.ticker)}><span class="chip word" title={t("tag.wordTitle")}>{t("tag.word")}</span></Show>
                          <For each={(d.themes ?? []) as string[]}>{(th) => <span class="chip">{themeLabel(lang, th)}</span>}</For>
                          <Show when={ext}><span innerHTML={ext} /></Show>
                        </div>
                      </div>
                      <div class="hype">
                        <div class="hbar"><i style={{ "--w": `${Math.max(2, d.mentions / maxMentions() * 100).toFixed(1)}%` }} /></div>
                        <div class="hm">
                          <span data-cell><b><Roll v={String(d.mentions)} k={k + ":m"} flash /></b></span>
                          <span>{d.noPrev ? t("src.today") : t("col.mentions")}</span>
                          <span class="mdelta" title={t("list.deltaTitle")}>{delta}</span>
                          <span class={`dchip ${mv.cls}`} title={t("col.move")}>{mv.txt}</span>
                        </div>
                      </div>
                      <div class="px">
                        <span data-cell><b>{d.price != null ? <>$<Roll v={d.price.toFixed(2)} k={k + ":p"} flash /></> : "-"}</b></span>
                        <Show when={d.chg != null} fallback={<span class="pill flat">-</span>}>
                          <span class={`pill ${d.chg > 0 ? "up" : d.chg < 0 ? "down" : "flat"}`}>{(d.chg > 0 ? "+" : "") + d.chg.toFixed(1)}%</span>
                        </Show>
                      </div>
                      <div class="more">
                        <div>{t("col.upvotes")}<b>{d.upvotes == null ? "–" : fmtInt(lang, d.upvotes)}</b></div>
                        <div classList={{ thin }} title={d.bidAskPct == null ? "" : thin ? t("list.bidaskThin") : t("list.bidaskTitle", { buy: Math.round(d.bidAskPct), sell: 100 - Math.round(d.bidAskPct) })}>
                          {d.bidAskPct != null ? t("card.buy", { v: Math.round(d.bidAskPct) }) : t("col.bidask")}
                          <Show when={d.bidAskPct != null} fallback={<b>-</b>}><span class="buy" style={{ "--b": `${d.bidAskPct}%` }} /></Show>
                        </div>
                        <div>{t("col.vol")}<b>{fmtVol(d.vol)}</b></div>
                      </div>
                    </div>
                  );
                }}</For>
              </Show>
            </div>
          </Show>
          <Show when={viewMode() === "grid"}>
            <div class="screener-grid">
              <For each={sortedRows().slice(0, 60)}>{(d: Row) => {
                const mv = rankMove(d);
                const up = (d.chg ?? 0) >= 0;
                return (
                  <div class="srt-card" role="button" tabindex={0}
                    onClick={() => openDetail(d.ticker)}
                    onKeyDown={(e) => { if (e.key === "Enter") openDetail(d.ticker); }}
                  >
                    <div class="srt-head">
                      <span class="srt-tk">{d.ticker}</span>
                      <span class="srt-name">{d.name || ""}</span>
                      <Show when={marketVal() === "stocks" && WORD_TICKERS.has(d.ticker)}><span class="chip word" title={t("tag.wordTitle")}>{t("tag.word")}</span></Show>
                      <span class={`srt-chg ${up ? "up" : "down"}`}>{d.price != null ? fmtPrice(d.price) : "-"} {d.chg != null ? (up ? "+" : "") + d.chg.toFixed(1) + "%" : ""}</span>
                    </div>
                    <div class="mini-chart" ref={(el: HTMLDivElement) => mountMiniChart(el, d.ticker)}></div>
                    <div class="srt-foot">
                      <span>{t("grid.mentions", { n: d.mentions ?? 0 })}</span>
                      <span>{t("grid.rank", { n: d.rank ?? "-" })} <span class={`pill ${mv.cls}`}>{mv.txt}</span></span>
                      <span>{t("grid.bidask", { v: d.bidAskPct != null ? d.bidAskPct.toFixed(0) + "%" : "-" })}</span>
                    </div>
                  </div>
                );
              }}</For>
            </div>
          </Show>
        </section>

        {/* ── 신호 ── */}
        <section hidden={activeTab() !== "signals"} aria-label={t("tab.signals")}>
          <div class="head">
            <div>
              <h2>{t("board.signals")}</h2>
              {/* 장외 세션 안내는 지도 카드 머리에 한 번만 (점검 D6) */}
              <p class="sub">{t("sig.note")}</p>
            </div>
            <span class="hint">{t("hint.signals")}</span>
          </div>
          <Show when={marketVal() === "stocks"} fallback={<p class="post-empty">{t("sig.stocksOnly")}</p>}>
            <Show when={viewMode() === "signals"}>
              <SignalMap lang={lang} signals={sigRows} onOpen={openFromMap} badge={SessionBadge} sfx={{ play: (n) => sfx?.play(n) }} onSurge={onSurge}
                sigNote={() => (sigErr() ? t("sig.queryFailed") : sigLoading() && !sigRows().length ? t("sig.loading") : "")} />
            </Show>

            <div class="sig-unrel">
              <button type="button" class="btn sig-unrel-btn" aria-expanded={histOpen()} title={t("sig.histTitle")}
                onClick={() => { setHistOpen(!histOpen()); if (!histOpen()) return; loadSigHist(); }}>
                {histOpen() ? "▾" : "▸"} {t("sig.hist")} <span class="cnt">{sigHist()?.length ?? "–"}</span>
              </button>
              <Show when={histOpen()}>
                <div class="tbl-x">
                  <table class="sig-table sig-hist">
                    <thead><tr>
                      <th class="left">{t("sig.hcol.time", { tz: tzLabel(lang) })}</th><th class="left">{t("sig.col.stock")}</th><th>{t("sig.hcol.level")}</th>
                      <th>{t("sig.hcol.mentions")}</th><th>{t("sig.hcol.p0")}</th><th>{t("sig.hcol.p1")}</th><th>{t("sig.hcol.chg")}</th>
                    </tr></thead>
                    <tbody>
                      <Show when={sigHist()?.length} fallback={
                        <tr><td class="empty" colspan="7">{sigHistErr() ? t("sig.histFailed") : sigHist() ? t("sig.histEmpty") : t("common.loading")}</td></tr>
                      }>
                        <For each={sigHist()!}>{(h) => {
                          const at = timeLabel(h.detected_at, lang);
                          return (
                            <tr tabindex="0" onClick={() => openDetail(h.ticker)} onKeyDown={(e) => { if (e.key === "Enter") openDetail(h.ticker); }}>
                              <td class="left dim">{at.day} {at.hm}</td>
                              <td class="left"><span class="tk">{h.ticker}</span></td>
                              <td>{h.level ? t(`level.${h.level}`) : "-"}<span class="dim"> · {stageName(lang, h.stage)}</span></td>
                              <td class="numc">{h.mentions ?? "-"}<span class="dim"> ({h.baseline != null ? h.baseline.toFixed(1) : "-"}, ×{h.ratio != null ? h.ratio.toFixed(1) : "-"})</span></td>
                              <td class="numc">{h.price != null ? fmtPrice(h.price) : "-"}</td>
                              <td class="numc">{h.last_price != null ? fmtPrice(h.last_price) : "-"}</td>
                              <td class="numc dim">{h.change_pct != null ? `${h.change_pct > 0 ? "+" : ""}${h.change_pct.toFixed(1)}%` : "-"}</td>
                            </tr>
                          );
                        }}</For>
                      </Show>
                    </tbody>
                  </table>
                </div>
                <p class="dim sig-hist-note">{t("sig.histNote")}</p>
              </Show>
            </div>

            <div class="sig-unrel">
              <button type="button" class="btn sig-unrel-btn" aria-expanded={unrelOpen()} onClick={() => setUnrelOpen(!unrelOpen())}
                title={t("sig.unrelTitle")}>
                {unrelOpen() ? "▾" : "▸"} {t("sig.unrel")} <span class="cnt">{sigUnrelated().length}</span>
              </button>
              <Show when={unrelOpen()}>
                <div class="tbl-x">
                  <table class="sig-table">
                    <thead><tr>
                      <th class="left">{t("sig.col.stock")}</th><th>{t("sig.col.price")}</th><th>{t("sig.col.p1")}</th><th>{t("sig.col.p5")}</th><th>{t("sig.col.mentions")}</th><th>{t("sig.col.source")}</th><th>{t("sig.col.short")}</th>
                    </tr></thead>
                    <tbody>
                      <Show when={sigUnrelated().length} fallback={
                        <tr><td class="empty" colspan="7">{sigErr() || (sigLoading() ? t("common.loading") : t("sig.unrelEmpty"))}</td></tr>
                      }>
                        <For each={sigUnrelated()}>{(u) => (
                          <tr tabindex="0" onClick={() => openDetail(u.ticker, u.name ?? undefined)}
                            onKeyDown={(e) => { if (e.key === "Enter") openDetail(u.ticker, u.name ?? undefined); }}>
                            <td class="left"><span class="tk">{u.ticker}</span><br /><span class="name">{u.name || ""}</span></td>
                            <td class="numc"><PriceCell price={u.price} session={u.price_session} /></td>
                            <td><span class={pctClass(u.p1)} title={p1Title(u.market_state, u.p1_overnight)}>{fmtPct(u.p1)}</span><OvernightTag on={u.p1_overnight} /></td>
                            <td><span class={pctClass(u.p5)}>{fmtPct(u.p5)}</span></td>
                            <td class="dim">{u.mentions}</td>
                            <td class="dim">{u.source === "screener" ? t("sig.src.screener") : t("sig.src.watch")}</td>
                            <td>{u.short_vol_pct != null ? <span class="dim">{u.short_vol_pct.toFixed(0)}%</span> : <span class="dim">-</span>}</td>
                          </tr>
                        )}</For>
                      </Show>
                    </tbody>
                  </table>
                </div>
              </Show>
            </div>
          </Show>
        </section>

        {/* ── 상세 (모달 대신 탭, #211) ── */}
        <section hidden={activeTab() !== "detail"} aria-labelledby="dlg-ticker-text">
          <div class="dtop">
            <button type="button" class="btn" onClick={() => goTab(viewMode() === "signals" ? "signals" : "rank")}>{t("dlg.back")}</button>
            <span class="sp" />
            <button type="button" class="btn dlg-close" aria-label={t("common.close")} onClick={closeDetail}>✕</button>
          </div>
          <div class="dhead">
            <div>
              <div><span class="tk" id="dlg-ticker-text">{dlgTicker()}</span><span class="nm">{dlgName()}</span></div>
              <div class="big"><Roll v={dlgPrice() || "–"} /></div>
            </div>
            <div class="dmeta">
              <div class="dlg-price">
                <span innerHTML={dlgChgHtml()}></span>
                <Show when={dlgExtPrice()}><span class="ext" title={t("dlg.extTitle")}>{dlgExtPrice()}</span></Show>
              </div>
              <p class="meta">{dlgRedditInfo()}</p>
            </div>
          </div>
          <div class="dgrid">
            <div class="chartcard">
              <div class="mh">
                <h3 class="h3">{t("dlg.chartTitle")}</h3>
                <span class="sp" />
                <div class="rng" role="group">
                  <For each={RANGES}>{(v) => (
                    <button type="button" class={dlgRange() === v ? "active" : ""} aria-pressed={dlgRange() === v} onClick={() => pickRange(v)}>{t(`range.${v}`)}</button>
                  )}</For>
                </div>
                <button type="button" class={"div-toggle" + (showDiv() ? " active" : "")} aria-pressed={showDiv()} onClick={() => { setShowDiv((v) => !v); if (lastChartData) drawChart(lastChartData); }}>{t("chart.divergence")}</button>
                <button type="button" class={"div-toggle" + (showMention() ? " active" : "")} aria-pressed={showMention()} onClick={() => { setShowMention((v) => !v); drawMentions(); }}>{t("chart.mentions")}</button>
              </div>
              <div class="men-legend px-legend">
                <span class="men-key"><i class="sw ma20"></i>{t("chart.legendMa20")}</span>
                <span class="men-key"><i class="sw ma50"></i>{t("chart.legendMa50")}</span>
                <span class="men-key"><i class="sw bb"></i>{t("chart.legendBb")}</span>
                <Show when={showDiv()}><span class="men-key"><i class="div-sw">▲▼</i>{t("chart.legendDiv")}</span></Show>
              </div>
              <Show when={showMention()}>
                <div class="men-legend">
                  <Show when={menDrawn()}>
                    <span class="men-key"><i class="sw m"></i>{t("chart.legendM")}</span>
                    <span class="men-key"><i class="sw b"></i>{t("chart.legendB")}</span>
                    <span class="men-key"><i class="sw k"></i>{t("chart.legendK")}{signalsHelp()}</span>
                  </Show>
                  <Show when={menEstDrawn()}>
                    <span class="men-key"><i class="sw e"></i>{t("chart.legendE")}</span>
                  </Show>
                  <Show when={mentionNote()}><span class="men-note" title={mentionTip() || undefined}>{mentionNote()}
                    <Show when={menSwitch()}>{" "}<button type="button" class="men-switch" onClick={() => pickRange("min")}>{t("chart.to5m")}</button></Show>
                  </span></Show>
                </div>
              </Show>
              <div id="chart-wrap" classList={{ dim: chartDim() }} ref={chartWrapRef}>
                <div class="chart-canvas" ref={chartContainerRef}></div>
                <div class="chart-msg" hidden={!chartMsg()}>{chartMsg()}</div>
                <div class="tip" id="chart-tip" hidden></div>
              </div>
              <div class="chart-meta">{chartMeta()}</div>
              <Show when={bidAskPct() != null}>
                <div class="dlg-bidask">
                  <div class="bidask-bar"><div class="bidask-buy" style={{ width: `${bidAskPct()}%` }}></div></div>
                  <div class="bidask-label">{t("bidask.label", { buy: Math.round(bidAskPct()!), sell: 100 - Math.round(bidAskPct()!) })}</div>
                </div>
              </Show>
              <div class="dlg-status">{dlgStatus()}</div>
            </div>
            <div class="side">
              <h3>{t("dlg.redditNow")}</h3>
              <Show when={rows().find(r => r.ticker === dlgTicker())} fallback={<p class="kv-text">{dlgRedditInfo()}</p>}>
                {(r) => (
                  <div class="kv">
                    <div>{r().noPrev ? t("src.today") : t("dlg.kvMentions")}<b>{fmtInt(lang, r().mentions)}</b></div>
                    <div>{t("col.upvotes")}<b>{r().upvotes == null ? "–" : fmtInt(lang, r().upvotes)}</b></div>
                    <div>{t("col.rank")}<b>#{r().rank}</b></div>
                    <div>{t("col.move")}<b>{rankMove(r()).txt}</b></div>
                  </div>
                )}
              </Show>
              <h3>{t("ta.title")}</h3>
              <p class="dlg-summary">{dlgSummary()}</p>
              <div class="kv">
                <For each={dlgIndicators()}>{([label, value]) => (
                  <div>{label}<b>{value}</b></div>
                )}</For>
              </div>
              <ul class="sig-list">
                <For each={dlgSignals()}>{(s) => (
                  <li>
                    <span class={`pill ${s.tone === "up" ? "up" : s.tone === "down" ? "down" : "flat"}`}>{s.label}</span>
                    <span>{s.text}</span>
                  </li>
                )}</For>
              </ul>
            </div>
          </div>

          <div class="dsecs">
            <Show when={isUSStockTicker(dlgTicker())}>
              <div class="dsec wide">
                <h3>{t("ins.title")} <span class="dlg-note">{t("ins.note")}</span></h3>
                <Show when={insiderLoading()}><p class="dlg-status">{t("ins.loading")}</p></Show>
                <Show when={!insiderLoading() && insiderD()}>
                  <Show when={insiderD()!.activity || insiderD()!.transactions.length}
                    fallback={<p class="dlg-status">{insiderD()!.error ? t("ins.failed") : t("ins.none")}</p>}>
                    <div class="isum">
                      <div>{t("ins.net")}<b>{insiderD()!.activity?.net_shares != null
                        ? (insiderD()!.activity!.net_shares! > 0 ? "+" : "") + t("ins.shares", { n: fmtInt(lang, insiderD()!.activity!.net_shares!) }) : "-"}</b></div>
                      <div>{t("ins.netPct")}<b>{insiderD()!.activity?.net_pct_shares != null
                        ? `${insiderD()!.activity!.net_pct_shares! > 0 ? "+" : ""}${insiderD()!.activity!.net_pct_shares!.toFixed(2)}%` : "-"}</b></div>
                      <div>{t("ins.counts")}<b>{insiderD()!.activity?.buy_count != null || insiderD()!.activity?.sell_count != null
                        ? `${insiderD()!.activity?.buy_count ?? "-"} / ${insiderD()!.activity?.sell_count ?? "-"}` : "-"}</b></div>
                    </div>
                    <ul class="post-list">
                      <Show when={insiderD()!.transactions.length} fallback={<li class="post-empty">{t("ins.noTx")}</li>}>
                        <For each={insiderD()!.transactions}>{(tx) => (
                          <li>
                            <span class="st-body">{tx.filer_name || t("ins.anon")}{tx.relation ? ` · ${tx.relation}` : ""}</span>
                            <span class="post-meta">{[t(INSIDER_KINDS.has(tx.kind) ? `ins.kind.${tx.kind}` : "ins.kind.other"), tx.shares != null ? t("ins.shares", { n: fmtInt(lang, tx.shares) }) : null, tx.value ? fmtM(tx.value) : null, ymdUTC(tx.date)].filter(Boolean).join(" · ")}</span>
                          </li>
                        )}</For>
                      </Show>
                    </ul>
                    <p class="dlg-note" style={{ margin: "6px 0 0" }}>{t("ins.footnote")}</p>
                  </Show>
                </Show>
              </div>
            </Show>
            <Show when={!isCryptoTicker(dlgTicker())}>
              <div class="dsec">
                <h3>{t("short.title")} <span class="dlg-note">{t("short.note")}</span></h3>
                <Show when={shortLoading()}><p class="dlg-status">{t("short.loading")}</p></Show>
                <Show when={!shortLoading() && shortD()}>
                  <Show when={shortD()!.interest || shortD()!.daily}
                    fallback={<p class="dlg-status">{t("short.failed")}</p>}>
                    <div class="kv">
                      <div>{t("short.float")}{siAsOf() ? t("short.asOf", { d: siAsOf()! }) : ""}<b>{shortD()!.interest?.short_pct_float != null
                        ? `${shortD()!.interest!.short_pct_float!.toFixed(1)}%${siTrend()}` : "-"}</b></div>
                      <div>{t("short.out")}<b>{shortD()!.interest?.short_pct_out != null
                        ? `${shortD()!.interest!.short_pct_out!.toFixed(1)}%` : "-"}</b></div>
                      <div>{t("short.days")}<b>{shortD()!.interest?.short_ratio != null
                        ? t("short.daysV", { v: shortD()!.interest!.short_ratio!.toFixed(1) }) : "-"}</b></div>
                      <div>{t("short.daily")}{shortD()!.daily ? ` (${finraMMDD(shortD()!.daily!.date)})` : ""}<b>{shortD()!.daily ? `${shortD()!.daily!.short_vol_pct.toFixed(1)}%` : "-"}</b></div>
                    </div>
                  </Show>
                </Show>
              </div>
            </Show>
            <Show when={stEnabled() && (stSent() || stEmpty())}>
              <div class="dsec">
                <Show when={stSent()} fallback={<p class="dlg-status">{stEmpty()}</p>}>
                  <h3>{t("st.title")} <Show when={stSent()!.tagged > 0}><span class="sent-note">{t("st.split", { bull: stSent()!.bullish_pct!.toFixed(0), bear: (100 - stSent()!.bullish_pct!).toFixed(0), n: stSent()!.tagged })}</span></Show></h3>
                  <Show when={(stSent()!.tagged ?? 0) > 0}>
                    <div class="sent-bar"><div class="sent-bull" style={{ width: `${stSent()!.bullish_pct}%` }}></div></div>
                  </Show>
                  <Show when={stSent()!.messages.length} fallback={<p class="dlg-status">{t("st.noMessages")}</p>}>
                    <ul class="post-list">
                      <For each={stSent()!.messages}>{(m) => (
                        <li>
                          <span class="st-body">{m.body}</span>
                          <span class="post-meta">{["@" + m.username, timeAgo(m.ts), m.sentiment === "Bullish" ? t("st.bullish") : m.sentiment === "Bearish" ? t("st.bearish") : null].filter(Boolean).join(" · ")}</span>
                        </li>
                      )}</For>
                    </ul>
                  </Show>
                </Show>
              </div>
            </Show>
            <div class="dsec">
              <h3>{redditInfo()?.title ?? t("posts.redditPlain")} <Show when={redditInfo()?.note}><span class="dlg-note">{redditInfo()!.note}</span></Show></h3>
              <Show when={redditInfo()?.notice}><p class="dlg-status">{redditInfo()!.notice}</p></Show>
              <ul class="post-list">
                <Show when={redditPosts().length} fallback={<li class="post-empty">{redditEmpty()}</li>}>
                  <For each={redditPosts()}>{(p) => (
                    <li>
                      <a href={p.url || "#"} target="_blank" rel="noopener noreferrer">{p.title || t("common.noTitle")}</a>
                      <span class="post-meta">{["r/" + (p.subreddit || "").replace(/^r\//, ""), timeAgo(p.ts)].filter(Boolean).join(" · ")}</span>
                    </li>
                  )}</For>
                </Show>
                <li><a href={redditSearchUrl(dlgTicker())} target="_blank" rel="noopener noreferrer">{t("posts.openReddit", { tk: dlgTicker().replace(/-USD$/, "") })}</a></li>
              </ul>
            </div>
            <div class="dsec">
              <h3>{t("posts.news")}</h3>
              <ul class="post-list">
                <Show when={newsPosts().length} fallback={<li class="post-empty">{newsEmpty()}</li>}>
                  <For each={newsPosts()}>{(p) => (
                    <li>
                      <a href={p.url || "#"} target="_blank" rel="noopener noreferrer">{p.title || t("common.noTitle")}</a>
                      <span class="post-meta">{[p.publisher, timeAgo(p.ts || null)].filter(Boolean).join(" · ")}</span>
                    </li>
                  )}</For>
                </Show>
              </ul>
            </div>
            <Show when={!isCryptoTicker(dlgTicker())}>
              <div class="dsec wide">
                <Show when={fundLoading()}><p class="dlg-status">{t("fund.loading")}</p></Show>
                <Show when={fundError()}><p class="dlg-status">{fundError()}</p></Show>
                <Show when={!fundLoading() && (fund() || !fundError())}>
                  <Show when={fund()?.cik} fallback={<p class="dlg-status">{t("fund.noSec")}</p>}>
                    <h3>{t("fund.title")} <Show when={fund()?.financials?.as_of}><span class="dlg-note">{t("fund.asOf", { d: fund()!.financials!.as_of })}</span></Show></h3>
                    <Show when={fund()?.financials} fallback={<p class="dlg-status">{t("fund.none")}</p>}>
                      <div class="kv">
                        <div>{t("fund.revenue")}<Show when={fund()!.financials!.periods?.revenues}><span class="dlg-note"> ({periodLabel(lang, fund()!.financials!.periods!.revenues)})</span></Show><b>{fmtM(fund()!.financials!.revenues_ttm)}</b></div>
                        <div>{t("fund.netIncome")}<Show when={fund()!.financials!.periods?.net_income}><span class="dlg-note"> ({periodLabel(lang, fund()!.financials!.periods!.net_income)})</span></Show><b>{fmtM(fund()!.financials!.net_income_ttm)}</b></div>
                        <div>{t("fund.assets")}<b>{fmtM(fund()!.financials!.total_assets)}</b></div>
                        <div>EPS<b>{fund()!.financials!.eps != null ? (fund()!.financials!.eps < 0 ? "-$" : "$") + Math.abs(fund()!.financials!.eps).toFixed(2) : "-"}</b></div>
                        <div>{t("fund.cash")}<b>{fmtM(fund()!.financials!.cash)}</b></div>
                        <div>{t("fund.opcf")}<Show when={fund()!.financials!.periods?.operating_cf}><span class="dlg-note"> ({periodLabel(lang, fund()!.financials!.periods!.operating_cf)})</span></Show><b>{fmtM(fund()!.financials!.operating_cf_ttm)}</b></div>
                      </div>
                    </Show>
                    <h3>{t("fund.filings")}</h3>
                    <Show when={(fund()?.filings.length ?? 0) > 0} fallback={<p class="dlg-status">{t("fund.noFilings")}</p>}>
                      <ul class="post-list">
                        <For each={fund()!.filings}>{(f) => (
                          <li>
                            <a href={f.url} target="_blank" rel="noopener noreferrer">{f.form}{f.docDesc && f.docDesc !== f.form ? " · " + f.docDesc : ""}</a>
                            <span class="post-meta">{f.date}</span>
                          </li>
                        )}</For>
                      </ul>
                    </Show>
                  </Show>
                </Show>
              </div>
            </Show>
          </div>
          <p class="disclaimer">{t("ta.disclaimer")}</p>
        </section>

        {/* 푸터 */}
        <footer>
          <h3>{t("footer.title")}</h3>
          <ul>
            <li>{t("footer.li1")}</li>
            <li>{t("footer.li2")}</li>
          </ul>
          <p class="disclaimer"><b class="hypeb">{t("footer.hype")}</b> {t("footer.disclaimer")}</p>
          <p class="privacy">{t("footer.privacy")}</p>
        </footer>
      </main>

      <Feedback lang={lang} screen={() => (detailOn() ? `detail:${dlgTicker()}` : viewMode())} />

      {/* Changelog 오버레이 */}
      <div class="cl-overlay" classList={{ open: clOpen() }} onClick={(e) => { if (e.target === e.currentTarget) closeChangelog(); }}>
        <div class="cl-panel" role="dialog" aria-modal="true" aria-labelledby="cl-title">
          <div class="cl-head">
            <h2 id="cl-title">{t("cl.title")}</h2>
            <button class="cl-close" aria-label={t("common.close")} onClick={closeChangelog}>&times;</button>
          </div>
          <div class="cl-body" innerHTML={clHtml()} />
        </div>
      </div>
    </>
  );
}
