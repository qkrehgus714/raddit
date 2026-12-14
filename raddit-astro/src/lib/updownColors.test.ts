import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 오르내림 색 (감사 D8, 오너 결정): 한국어 = 오름 빨강·내림 파랑, 영어 = 오름 초록·내림 빨강.
// 페이지 언어(<html lang>)로 CSS 변수만 바꾼다 — 캔들·등락 알약·타일·지도 모두 var(--up)/var(--down) 을 읽는다.
const css = readFileSync(new URL("../layouts/Layout.astro", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** 선택자 블록 안의 변수 값. dark=true 면 prefers-color-scheme: dark 안의 블록. */
function vars(selector: string, dark: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  const re = new RegExp(selector.replace(/[()]/g, "\\$&") + "\\s*\\{([^}]*)\\}", "g");
  for (let m; (m = re.exec(css)); ) {
    // 바로 앞 다크 @media 의 중괄호가 아직 열려 있으면 그 안이다
    const at = css.lastIndexOf("@media (prefers-color-scheme: dark)", m.index);
    const seg = at >= 0 ? css.slice(at, m.index) : "";
    const inDark = at >= 0 && seg.split("{").length - seg.split("}").length > 0;
    if (inDark !== dark) continue;
    for (const d of m[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[d[1]] = d[2].trim();
  }
  return out;
}
function hue(hex: string): number {
  const n = parseInt(hex.replace("#", "").slice(0, 6), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (!d) return 0;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
const isRed = (c: string) => { const h = hue(c); return h >= 330 || h <= 15; };
const isGreen = (c: string) => { const h = hue(c); return h >= 90 && h <= 165; };
const isBlue = (c: string) => { const h = hue(c); return h >= 200 && h <= 250; };

describe("오르내림 색 — 페이지 언어별 (D8)", () => {
  for (const dark of [false, true]) {
    const mode = dark ? "다크" : "라이트";
    it(`영어(기본) ${mode}: 오름 초록 · 내림 빨강`, () => {
      const v = vars(":root", dark);
      expect(isGreen(v["--up"]), v["--up"]).toBe(true);
      expect(isRed(v["--down"]), v["--down"]).toBe(true);
    });
    it(`한국어 ${mode}: 오름 빨강 · 내림 파랑`, () => {
      const v = vars(":root:lang(ko)", dark);
      expect(isRed(v["--up"]), v["--up"]).toBe(true);
      expect(isBlue(v["--down"]), v["--down"]).toBe(true);
      expect(v["--up-soft"] && v["--down-soft"]).toBeTruthy();
    });
  }
  it("값이 바뀔 때 칸을 물들이는 색(fl-up/fl-dn)도 오르내림 변수를 쓴다", () => {
    expect(css).toMatch(/\.fl-up\s*\{[^}]*var\(--up\)/);
    expect(css).toMatch(/\.fl-dn\s*\{[^}]*var\(--down\)/);
  });
  it("오르내림이 아닌 곳(실시간 점·오류 글자)은 언어 따라 바뀌지 않는다", () => {
    for (const sel of [".live {", ".live::before {", ".status.error {", ".cl-error {"]) {
      const i = css.indexOf(sel);
      expect(i, sel).toBeGreaterThan(-1);
      const rule = css.slice(i, css.indexOf("}", i));
      expect(rule, sel).not.toMatch(/var\(--(up|down)\)/);
    }
  });
});
