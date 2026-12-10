/**
 * 화면 표기 — 서버·클라이언트가 같이 쓰는 순수 함수와 문구. 런타임 의존성이 없어야 한다
 * (Dashboard 번들에 들어간다).
 */
import { translate, type Lang } from "./i18n";

export function fmtVol(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "-";
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(1) + "B";
  if (a >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (a >= 1e3) return (v / 1e3).toFixed(1) + "K";
  return String(Math.round(v));
}

export function fmtPrice(v: number): string {
  return "$" + (Math.abs(v) < 1 ? v.toFixed(3) : v.toFixed(2));
}

/** ApeWisdom 의 name 은 HTML 엔티티가 이스케이프된 채로 온다 (S&amp;P). */
export function decodeEntities(s: string): string;
export function decodeEntities(s: string | undefined): string | undefined;
export function decodeEntities(s: string | undefined): string | undefined {
  return s?.replace(/&#0?39;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/**
 * 신호 단계 이름. 신호등 색(초록·주황·파랑)은 매수·주의·매도로 읽히고 파랑이 하락색과 겹쳐서
 * 말로 바꿨다 (#174). 색으로 구분하지 않는다. 문구는 i18n 사전(stage.*)에 있다.
 */
export type Stage = "early" | "active" | "down";
export const stageName = (lang: Lang, s: Stage) => translate(lang, `stage.${s}`);
export const stageDesc = (lang: Lang, s: Stage) => translate(lang, `stageDesc.${s}`);

/** 시세의 세션 — 가격 옆에 어떤 가격인지 밝힐 때 쓴다. */
export type PriceSession = "regular" | "pre" | "post" | "overnight";
export const sessionTag = (lang: Lang, s: PriceSession) => translate(lang, `sess.${s}`);

/**
 * 장외 등락 배지 라벨 (#111). 야후 v7/quote 의 marketState 를 받는다.
 * 정규장·미확인 세션(PREPRE 등)은 null — 배지를 그리지 않는다.
 * CLOSED 는 애프터 장 마감 뒤 야간 시작 전(20–21시 점검 휴지 포함)이라 애프터 가격을 쓴다.
 */
export function extSessionLabel(state: string | null | undefined, lang: Lang = "ko"): string | null {
  if (state === "PRE") return sessionTag(lang, "pre");
  if (state === "OVERNIGHT") return sessionTag(lang, "overnight");
  if (state === "POST" || state === "POSTPOST" || state === "CLOSED") return sessionTag(lang, "post");
  return null;
}
