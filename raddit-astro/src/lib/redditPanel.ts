/** 종목 상세 "레딧 게시물" 칸의 문구 — 수집이 멈췄을 때 언제까지 모은 것인지 사실대로 말한다. */
import { monthDay, timeLabel, tzLabel } from "./displayTime";
import { timeAgo, translate, type Lang } from "./i18n";
import type { PostsHealth } from "./postsHealth";

/** raddit-reddit 의 보존 기간(REDDIT_RETENTION_DAYS 기본값). 이보다 오래 멈추면 저장분이 모두 지워진다. */
const RETENTION_MIN = 30 * 1440;

export interface RedditPanel { title: string; note: string; notice: string; empty: string }

export function redditPanel(lang: Lang, h: PostsHealth | null | undefined): RedditPanel {
  if (!h?.last_at || h.lag_min == null) {
    return {
      title: translate(lang, "posts.redditPlain"), note: "",
      notice: translate(lang, "posts.unknown"), empty: translate(lang, "posts.unknownNone"),
    };
  }
  const ts = Date.parse(h.last_at) / 1000;
  if (!h.stale) {
    return {
      title: translate(lang, "posts.reddit"), notice: "", empty: translate(lang, "posts.redditNone"),
      note: translate(lang, "posts.latest", { ago: timeAgo(lang, ts, ts + h.lag_min * 60) }),
    };
  }
  const d = monthDay(ts, lang);
  const notice = translate(lang, "posts.stalled", { at: `${d}${lang === "ko" ? "" : ","} ${timeLabel(ts, lang).hm} ${tzLabel(lang)}` });
  if (h.lag_min >= RETENTION_MIN) {
    return { title: translate(lang, "posts.redditPlain"), note: "", notice, empty: translate(lang, "posts.expired") };
  }
  return {
    title: translate(lang, "posts.redditThrough", { d }), note: "", notice,
    empty: translate(lang, "posts.stalledNone", { d }),
  };
}

/** 레딧 최신순 검색 — 크립토("BTC-USD")는 원심볼로 */
export const redditSearchUrl = (ticker: string) =>
  `https://www.reddit.com/search/?q=${encodeURIComponent(ticker.replace(/-USD$/, ""))}&sort=new`;
