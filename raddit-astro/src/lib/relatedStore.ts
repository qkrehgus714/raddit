/**
 * 관련 소식 보관 (relatedNews.ts 의 규칙으로 고른 것). 외부 요청은 신호 폴러 뒤에서만 하고,
 * /api/signals 는 peekRelated 로 들고 있는 값만 읽는다 — 화면을 열어도 요청이 생기지 않고,
 * 출처가 느리거나 실패해도 신호 응답은 기다리지 않는다.
 *
 * 출처: 앱이 이미 쓰는 야후 파이낸스 뉴스 검색과 SEC EDGAR. SEC 는 서버 env SEC_USER_AGENT 에
 * 실제 연락처가 있을 때만 부른다.
 */
import { pickFiling, pickNews, RELATED, RELATED_FORMS, type RelatedNews, type RelatedState } from "./relatedNews";
import { etDay } from "./tz";
import * as up from "./upstream";

/** 야후가 어쩌다 한 번 빈 목록을 준다(2026-12-31 같은 시각 서버 셋 중 하나). 못 찾은 것은 금방 다시 본다 */
const TTL_MS = { found: 30 * 60_000, none: 5 * 60_000, error: 5 * 60_000, unnamed: 5 * 60_000 } as const;
const KEEP_MS = 36 * 3600_000;
const MAX_KEEP = 60;

export interface RelatedDeps {
  news: (ticker: string) => Promise<up.NewsItem[]>;
  /** null 이면 공시를 보지 않는다 */
  filings: ((ticker: string) => Promise<up.SecFiling[]>) | null;
}
/** 대형주는 하루 기사가 수십 건이라 기본 25건으로는 반나절도 못 덮는다 */
const REAL: RelatedDeps = {
  news: t => up.fetchNews(t, 50),
  filings: up.secContactSet() ? t => up.fetchRecentFilings(t, f => RELATED_FORMS.test(f)) : null,
};

interface Entry { anchor: number; checkedAt: number; status: "found" | "none" | "error" | "unnamed"; item: RelatedNews | null }
const store = new Map<string, Entry>();
let running = false;

/** 테스트 전용 */
export function _resetRelated(): void { store.clear(); running = false; }

export function peekRelated(ticker: string): RelatedState {
  const e = store.get(ticker);
  if (!e || e.status === "unnamed") return { status: "pending", item: null };
  return { status: e.status, item: e.item };
}

export interface RelatedTarget { ticker: string; name: string | null; first_seen: number | null }

/** 오래된 것만 하나씩 다시 받는다. 던지지 않는다. 이미 도는 중이면 그냥 돌아간다. */
export async function refreshRelated(targets: RelatedTarget[], deps: RelatedDeps = REAL, nowMs: number = Date.now()): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (const [t, e] of store) if (nowMs - e.checkedAt > KEEP_MS) store.delete(t);
    for (const t of targets) {
      const prev = store.get(t.ticker);
      // 첫 포착 시각이 없으면(이력 DB 없음·대체 출처) 우리가 처음 본 때를 쓴다
      const anchor = t.first_seen ?? prev?.anchor ?? Math.floor(nowMs / 1000);
      const learned = prev?.status === "unnamed" && !!t.name;
      if (prev && !learned && prev.anchor === anchor && nowMs - prev.checkedAt < TTL_MS[prev.status]) continue;
      const [news, filings] = await Promise.allSettled([
        deps.news(t.ticker), deps.filings ? deps.filings(t.ticker) : Promise.resolve([]),
      ]);
      let item = news.status === "fulfilled" ? pickNews(news.value, { ticker: t.ticker, names: [t.name], at: anchor }) : null;
      if (!item && filings.status === "fulfilled") item = pickFiling(filings.value, anchor, etDay);
      // 새 기사에 밀려 목록에서 빠진 것은 아직 급증 시각과 가까우면 그대로 둔다
      if (!item && prev?.item && (prev.item.ts == null ? prev.anchor === anchor : prev.item.ts >= anchor - RELATED.BEFORE_SEC)) item = prev.item;
      const failed = news.status === "rejected" || filings.status === "rejected";
      store.delete(t.ticker);
      // 한쪽이라도 못 봤으면 "없음"이라고 하지 않는다. 회사 이름을 모르면(시세가 아직 안 옴) 제목을 가릴 수 없으니 역시 아니다
      store.set(t.ticker, { anchor, checkedAt: nowMs, status: item ? "found" : failed ? "error" : t.name ? "none" : "unnamed", item });
      while (store.size > MAX_KEEP) store.delete(store.keys().next().value!);
    }
  } finally {
    running = false;
  }
}
