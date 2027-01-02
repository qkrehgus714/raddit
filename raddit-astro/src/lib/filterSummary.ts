/** 휴대폰에서 접힌 필터 버튼의 글자 — "필터 · $5 미만 · r/pennystocks" (감사 D3). */
import { themeLabel, translate, type Lang } from "./i18n";

export interface FilterState {
  market: string;
  /** 고른 서브레딧의 표시 이름. 전체면 null */
  sub: string | null;
  price: string;
  cryptoPrice: string;
  theme: string;
}

export function filterSummary(lang: Lang, f: FilterState): string {
  const parts: string[] = [];
  const crypto = f.market === "crypto";
  if (crypto) parts.push(translate(lang, "ctl.crypto"));
  const p = crypto ? f.cryptoPrice : f.price;
  if (p && p !== "0") parts.push(translate(lang, "ctl.under", { p }));
  if (f.sub) parts.push(f.sub);
  if (f.theme && f.theme !== "all") parts.push(themeLabel(lang, f.theme));
  if (!parts.length) parts.push(translate(lang, "ctl.themeAll"));
  return [translate(lang, "ctl.filters"), ...parts].join(" · ");
}

/** 맨 위 숫자의 범위 글자 — "$5 미만 8종목" (점검 D5). 크립토거나 가격 필터가 없으면 "목록". */
export function scopeText(lang: Lang, s: { market: string; maxPrice: number; n?: number }): string {
  const under = s.market === "stocks" && s.maxPrice > 0;
  if (under) return s.n != null ? translate(lang, "scope.underN", { p: s.maxPrice, n: s.n }) : translate(lang, "scope.under", { p: s.maxPrice });
  return s.n != null ? translate(lang, "scope.listN", { n: s.n }) : translate(lang, "scope.list");
}
