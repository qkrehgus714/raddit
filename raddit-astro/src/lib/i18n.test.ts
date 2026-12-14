import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  analysisText, errText, firstAcceptLanguage, langFromLocale, MESSAGES, periodLabel, readCookie, resolveLang,
  THEME_EN, themeLabel, timeAgo, translate, type MsgKey,
} from "./i18n";
import { analyze, type Point } from "./indicators";

const HANGUL = /[가-힣]/;
const keys = (o: object) => Object.keys(o).sort();
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
/** 영어에서 비워 둔 단위(한국어 "개·종목·회" 접미사) — 영어는 숫자만 보인다 */
const EMPTY_OK = new Set(["tile.unitTickers", "tile.unitStocks", "tile.unitTimes"]);

describe("사전 — 두 언어가 같은 키를 가진다", () => {
  it("ko 에 있는 키는 en 에도, en 에 있는 키는 ko 에도 있다", () => {
    const ko = keys(MESSAGES.ko), en = keys(MESSAGES.en);
    expect(en.filter(k => !ko.includes(k)), "en 에만 있는 키").toEqual([]);
    expect(ko.filter(k => !en.includes(k)), "en 에 빠진 키").toEqual([]);
  });

  it("빈 문구가 없다 (영어 단위 접미사 제외)", () => {
    for (const lang of ["ko", "en"] as const) {
      for (const [k, v] of Object.entries(MESSAGES[lang])) {
        if (lang === "en" && EMPTY_OK.has(k)) continue;
        expect(v.trim(), `${lang}:${k}`).not.toBe("");
      }
    }
  });

  it("자리표시자({name})가 두 언어에서 같다", () => {
    for (const k of Object.keys(MESSAGES.ko) as MsgKey[]) {
      expect(placeholders(MESSAGES.en[k]), k).toEqual(placeholders(MESSAGES.ko[k]));
    }
  });

  it("영어 문구에 한글이 남아 있지 않다", () => {
    for (const [k, v] of Object.entries(MESSAGES.en)) expect(HANGUL.test(v), `en:${k} = ${v}`).toBe(false);
  });
});

describe("문구 규칙 — 가격 예측·투자 권유 표현 금지", () => {
  const EN_BANNED = /\b(buy now|sell now|price target|will (rise|fall|go up|go down|drop)|expected to|should (buy|sell)|rebound|bounce|imminent|recommend|guaranteed|moon)\b/i;
  const KO_BANNED = /(반등 여지|임박|유의|추천|목표가|오를 것|내릴 것|매수하세요|매도하세요)/;
  it("영어", () => {
    for (const [k, v] of Object.entries(MESSAGES.en)) expect(EN_BANNED.test(v), `en:${k} = ${v}`).toBe(false);
  });
  it("한국어", () => {
    for (const [k, v] of Object.entries(MESSAGES.ko)) expect(KO_BANNED.test(v), `ko:${k} = ${v}`).toBe(false);
  });
  it("영어 면책 문구는 'Not financial advice' 그대로", () => {
    for (const k of ["page.description", "footer.disclaimer", "ta.disclaimer", "ins.footnote"] as MsgKey[]) {
      expect(MESSAGES.en[k], k).toContain("Not financial advice");
    }
  });
});

describe("translate", () => {
  it("자리표시자를 채운다", () => {
    expect(translate("en", "ago.hour", { n: 3 })).toBe("3h ago");
    expect(translate("ko", "ago.hour", { n: 3 })).toBe("3시간 전");
  });
  it("모르는 자리표시자는 그대로 둔다", () => {
    expect(translate("en", "ago.hour")).toBe("{n}h ago");
  });
  it("$ 가 붙은 가격 자리표시자", () => {
    expect(translate("en", "ctl.under", { p: 5 })).toBe("Under $5");
    expect(translate("ko", "ctl.under", { p: 5 })).toBe("$5 미만");
  });
});

describe("언어 결정", () => {
  it("?lang > 저장된 선택 > 브라우저 언어", () => {
    expect(resolveLang({ query: "en", saved: "ko", locale: "ko-KR" })).toBe("en");
    expect(resolveLang({ query: "ko", saved: "en", locale: "en-US" })).toBe("ko");
    expect(resolveLang({ query: "fr", saved: "ko", locale: "en-US" })).toBe("ko");
    expect(resolveLang({ query: null, saved: null, locale: "ko-KR" })).toBe("ko");
    expect(resolveLang({ query: null, saved: "xx", locale: "de-DE" })).toBe("en");
  });
  it("한국어가 아니면 EN, 언어 정보가 없으면(크롤러) EN", () => {
    expect(langFromLocale("ko")).toBe("ko");
    expect(langFromLocale("KO-kr")).toBe("ko");
    expect(langFromLocale("en-GB")).toBe("en");
    expect(langFromLocale("ja-JP")).toBe("en");
    expect(langFromLocale("kok")).toBe("en"); // 콘칸어 — ko 로 시작하지만 한국어가 아니다
    expect(langFromLocale(null)).toBe("en");
    expect(langFromLocale("")).toBe("en");
  });
  it("Accept-Language 는 q 값이 가장 큰 언어", () => {
    expect(firstAcceptLanguage("ko-KR,ko;q=0.9,en-US;q=0.8")).toBe("ko-KR");
    expect(firstAcceptLanguage("en-US;q=0.5, ko;q=0.9")).toBe("ko");
    expect(firstAcceptLanguage("*")).toBeNull();
    expect(firstAcceptLanguage("")).toBeNull();
    expect(firstAcceptLanguage(null)).toBeNull();
  });
  it("쿠키 읽기", () => {
    expect(readCookie("a=1; raddit-lang=en; b=2", "raddit-lang")).toBe("en");
    expect(readCookie("raddit-lang2=ko", "raddit-lang")).toBeNull();
    expect(readCookie(null, "raddit-lang")).toBeNull();
  });
});

describe("숫자·날짜 표기가 언어를 따른다", () => {
  const now = 1_800_000_000;
  it("상대 시각", () => {
    expect(timeAgo("en", now - 3 * 3600, now)).toBe("3h ago");
    expect(timeAgo("ko", now - 3 * 3600, now)).toBe("3시간 전");
    expect(timeAgo("en", now - 20, now)).toBe("1m ago");
    expect(timeAgo("ko", now - 2 * 86400, now)).toBe("2일 전");
    expect(timeAgo("en", null, now)).toBe("");
  });
  it("재무 기간 라벨", () => {
    expect(periodLabel("en", "연간 · 2025-09 결산")).toBe("Annual · FY ending 2025-09");
    expect(periodLabel("en", "3개월 · ~2025-09")).toBe("3 mo · to 2025-09");
    expect(periodLabel("en", "~2025-09")).toBe("~2025-09");
    expect(periodLabel("ko", "연간 · 2025-09 결산")).toBe("연간 · 2025-09 결산");
  });
  it("서버 한국어 오류는 영어 화면에서 HTTP 상태로", () => {
    expect(errText("en", "잘못된 티커입니다.", 400)).toBe("HTTP 400");
    expect(errText("ko", "잘못된 티커입니다.", 400)).toBe("잘못된 티커입니다.");
    expect(errText("en", "Failed to fetch")).toBe("Failed to fetch");
  });
});

describe("테마 이름", () => {
  // upstream.ts 의 테마 표(THEME_TICKERS·CRYPTO_THEME_TICKERS)에 테마가 늘면 영어 이름도 있어야 한다
  const src = readFileSync(new URL("./upstream.ts", import.meta.url), "utf8");
  const block = (name: string) => {
    const start = src.indexOf(`const ${name}`);
    return src.slice(start, src.indexOf("\n};", start));
  };
  const themes = ["THEME_TICKERS", "CRYPTO_THEME_TICKERS"]
    .flatMap(n => [...block(n).matchAll(/^\s*"([^"]+)":\s*\[/gm)].map(m => m[1]));
  it("표를 찾았다", () => expect(themes.length).toBeGreaterThan(20));
  it("한글 테마는 모두 영어 이름이 있다", () => {
    const missing = themes.filter(t => HANGUL.test(t) && !THEME_EN[t]);
    expect(missing).toEqual([]);
    for (const t of themes) expect(HANGUL.test(themeLabel("en", t)), t).toBe(false);
  });
  it("한국어 화면은 원래 이름", () => expect(themeLabel("ko", "반도체")).toBe("반도체"));
});

describe("서버 분석 문구 — 키로 화면 언어를 다시 만든다", () => {
  // 오르내림이 섞인 300일 시세 — 여러 분기의 신호가 나온다
  const pts: Point[] = Array.from({ length: 300 }, (_, i) => {
    const c = 2 + Math.sin(i / 9) * 0.6 + i * 0.004 + (i > 290 ? (i - 290) * 0.25 : 0);
    return { t: 1_700_000_000 + i * 86400, o: c, h: c * 1.03, l: c * 0.97, c, v: 1e6 * (i > 294 ? 6 : 1 + (i % 5) / 10) };
  });
  const a = analyze(pts, {});
  it("신호가 여럿 나온다", () => expect(a.signals.length).toBeGreaterThan(3));
  it("한국어 text 는 키로 만든 문구와 같다 (기존 응답 호환)", () => {
    expect(a.summary).toBe(analysisText("ko", a.summary_key));
    for (const s of a.signals) {
      expect(s.text).toBe(analysisText("ko", s.key, s.params));
      expect(s.label).toBe(analysisText("ko", s.label_key));
    }
    expect(a.indicators.macd_text).toBe(a.macd ? analysisText("ko", a.macd.key, a.macd.params) : null);
  });
  it("영어로 다시 만들면 한글·빈 자리표시자가 없다", () => {
    const all = [analysisText("en", a.summary_key), ...a.signals.flatMap(s => [analysisText("en", s.key, s.params), analysisText("en", s.label_key)])];
    if (a.macd) all.push(analysisText("en", a.macd.key, a.macd.params));
    for (const s of all) {
      expect(HANGUL.test(s), s).toBe(false);
      expect(s, s).not.toMatch(/\{\w+\}/);
    }
  });
  it("MACD 교차 시점({when})은 화면 언어로", () => {
    expect(analysisText("en", "an.macdText.golden", { days: 0 })).toBe("Crossed above signal today");
    expect(analysisText("en", "an.macdText.dead", { days: 3 })).toBe("Crossed below signal 3d ago");
    expect(analysisText("ko", "an.macdText.golden", { days: 3 })).toBe("시그널선 위로 교차 3일 전");
  });
  it("기술 분석 문구는 사실만 — 예측·평가 말 없음 (감사 D2)", () => {
    const BAN = {
      ko: ["모멘텀", "전환", "과열", "과매수", "과매도", "긍정", "부정", "추세", "골든크로스", "데드크로스"],
      en: ["momentum", "turned", "overheat", "overbought", "oversold", "positive", "negative", "trend", "golden", "death"],
    } as const;
    for (const lang of ["ko", "en"] as const) {
      for (const [k, v] of Object.entries(MESSAGES[lang])) {
        if (!k.startsWith("an.") || k.startsWith("an.lbl.")) continue;
        for (const w of BAN[lang]) expect(v.toLowerCase(), `${lang} ${k}`).not.toContain(w);
      }
    }
  });
  it("시세가 모자라면 안내 문구 키", () => {
    expect(analyze(pts.slice(0, 3), {}).summary_key).toBe("an.insufficient");
  });
});

describe("화면 문자열은 사전을 거친다", () => {
  // 컴포넌트 소스에서 주석을 걷어낸 뒤 한글이 남아 있으면 번역을 빠뜨린 것이다
  const strip = (s: string) => s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  for (const f of ["../components/Dashboard.tsx", "../components/SignalMap.tsx", "../components/LangToggle.tsx", "../layouts/Layout.astro"]) {
    it(f, () => {
      const lines = strip(readFileSync(new URL(f, import.meta.url), "utf8")).split("\n").filter(l => HANGUL.test(l));
      expect(lines).toEqual([]);
    });
  }
  it("컴포넌트가 부르는 t(\"...\") 키는 사전에 있다", () => {
    for (const f of ["../components/Dashboard.tsx", "../components/SignalMap.tsx"]) {
      const src = readFileSync(new URL(f, import.meta.url), "utf8");
      const used = [...src.matchAll(/\bt\("([\w.]+)"/g)].map(m => m[1]);
      expect(used.length, f).toBeGreaterThan(10);
      for (const k of used) expect(k in MESSAGES.ko, `${f}: ${k}`).toBe(true);
    }
  });
});

describe("첫 방문 인라인 스크립트(Layout.astro)", () => {
  const src = readFileSync(new URL("../layouts/Layout.astro", import.meta.url), "utf8");
  it("제어 문자가 섞이지 않았다", () => expect(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(src)).toBe(false));
  it("navigator.language 판정이 langFromLocale 과 같다", () => {
    const m = /\(\/(\^ko[^/]*)\/i\.test\(navigator\.language/.exec(src);
    expect(m, "정규식을 찾지 못함").not.toBeNull();
    const re = new RegExp(m![1], "i");
    for (const loc of ["ko", "ko-KR", "KO_kr", "en-US", "kok", "ja", ""]) {
      expect(re.test(loc) ? "ko" : "en", loc).toBe(langFromLocale(loc));
    }
  });
});
