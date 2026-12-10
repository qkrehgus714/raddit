/**
 * KO | EN 스위치. 화면 문구는 서버 렌더 때 정해지므로(서버가 만든 문구·차트 포맷까지 한 언어로 맞춘다)
 * 고르면 선택을 저장하고 페이지를 다시 연다.
 */
import { LANG_COOKIE, LANG_STORAGE, LANGS, type Lang } from "../lib/i18n";

/** 선택 저장 — localStorage(요구 사항) + 쿠키(서버가 첫 화면을 그 언어로 그리게). 쿠키가 막혔으면 false. */
export function saveLang(lang: Lang): boolean {
  try { localStorage.setItem(LANG_STORAGE, lang); } catch { /* 사생활 보호 모드 등 */ }
  try {
    document.cookie = `${LANG_COOKIE}=${lang}; path=/; max-age=31536000; samesite=lax`;
    return document.cookie.split(";").some(c => c.trim() === `${LANG_COOKIE}=${lang}`);
  } catch { return false; }
}

/** 고른 언어로 다시 연다. 쿠키가 저장되면 ?lang 없이, 아니면 ?lang= 으로 강제한다. */
export function switchLang(lang: Lang) {
  const url = new URL(location.href);
  if (saveLang(lang)) url.searchParams.delete("lang");
  else url.searchParams.set("lang", lang);
  location.href = url.toString();
}

export default function LangToggle(props: { lang: Lang; label: string }) {
  return (
    <span class="lang-toggle" role="group" aria-label={props.label}>
      {LANGS.map((l, i) => (
        <>
          {i > 0 ? <span class="sep" aria-hidden="true">|</span> : null}
          <button type="button" lang={l} classList={{ active: props.lang === l }} aria-pressed={props.lang === l}
            onClick={() => { if (l !== props.lang) switchLang(l); }}>{l.toUpperCase()}</button>
        </>
      ))}
    </span>
  );
}
