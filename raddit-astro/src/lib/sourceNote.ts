/** 언급 수가 평소와 다른 출처이거나 멈춰 있을 때 화면에 내는 안내. 정상이면 null. */
import { monthDay, timeLabel, tzLabel } from "./displayTime";
import { translate, type Lang } from "./i18n";
import type { MentionSourceInfo } from "./mentionSource";

export interface SourceNote { text: string; /** 출처 링크 — Tradestie 는 링크 표시가 사용 조건이다 */ href: string | null }

export function sourceNote(lang: Lang, s: MentionSourceInfo | null | undefined): SourceNote | null {
  if (!s) return null;
  const at = (ts: number) => ({ t: `${monthDay(ts, lang)} ${timeLabel(ts, lang).hm}`, tz: tzLabel(lang) });
  if (s.id === "tradestie") {
    const when = s.updated == null ? "" : " " + translate(lang, "src.updated", at(s.updated));
    return { text: translate(lang, "src.tradestie") + when, href: "https://tradestie.com/" };
  }
  if (!s.reason) return null;
  if (s.since == null) return { text: translate(lang, "src.stoppedUnknown"), href: null };
  return { text: translate(lang, "src.stopped", at(s.since)), href: null };
}
