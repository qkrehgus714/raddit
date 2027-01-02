import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OG_IMAGE, SITE_URL } from "../lib/site";
import { firstAcceptLanguage, resolveLang, translate } from "../lib/i18n";

// 링크 미리보기 (#209) — X·카카오 등 크롤러는 head 의 정적 메타만 읽는다.
const layout = readFileSync(new URL("./Layout.astro", import.meta.url), "utf8");
const pngUrl = new URL("../../public/og.png", import.meta.url);

/** PNG IHDR 의 가로·세로 */
function pngSize(buf: Buffer): { w: number; h: number } {
  expect(buf.subarray(1, 4).toString("latin1")).toBe("PNG");
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

describe("미리보기 이미지 파일", () => {
  it("public/og.png 는 1200x630 PNG", () => {
    expect(pngSize(readFileSync(pngUrl))).toEqual({ w: OG_IMAGE.width, h: OG_IMAGE.height });
    expect([OG_IMAGE.width, OG_IMAGE.height]).toEqual([1200, 630]);
  });
  it("300KB 미만", () => {
    expect(statSync(pngUrl).size).toBeLessThan(300 * 1024);
  });
});

describe("이미지 URL", () => {
  it("운영 도메인의 https 절대 URL 이고 public 파일 경로와 맞다", () => {
    expect(SITE_URL).toBe("https://raddit-app.duckdns.org");
    expect(OG_IMAGE.url).toBe("https://raddit-app.duckdns.org/og.png");
    expect(new URL(OG_IMAGE.url).pathname).toBe("/og.png");
  });
});

describe("Layout 의 미리보기 메타", () => {
  const meta = (attr: "property" | "name", key: string) =>
    new RegExp(`<meta ${attr}="${key.replace(/[.:]/g, "\\$&")}" content=\\{([^}]+)\\}`).exec(layout)?.[1]?.trim();

  it.each([
    ["property", "og:image", "OG_IMAGE.url"],
    ["property", "og:image:width", "String(OG_IMAGE.width)"],
    ["property", "og:image:height", "String(OG_IMAGE.height)"],
    ["property", "og:image:alt", "OG_IMAGE.alt"],
    ["name", "twitter:image", "OG_IMAGE.url"],
    ["name", "twitter:image:alt", "OG_IMAGE.alt"],
  ] as const)("%s %s", (attr, key, expr) => {
    expect(meta(attr, key)).toBe(expr);
  });

  it("twitter:card 는 큰 이미지 카드", () => {
    expect(layout).toContain('<meta name="twitter:card" content="summary_large_image">');
  });

  it("제목·설명은 화면 언어를 따른다 (KO/EN 전환 유지)", () => {
    expect(meta("property", "og:title")).toBe("title");
    expect(meta("property", "og:description")).toBe("description");
    expect(meta("name", "twitter:title")).toBe("title");
    expect(meta("name", "twitter:description")).toBe("description");
    expect(layout).toMatch(/const title = translate\(lang, "page\.title"\)/);
  });

  it("이미지 alt 는 영어 (이미지 속 글자가 영어)", () => {
    expect(OG_IMAGE.alt).toMatch(/^[\x20-\x7e—]+$/);
    expect(OG_IMAGE.alt).toMatch(/raddit/);
  });
});

describe("크롤러가 받는 언어", () => {
  // Twitterbot 등은 쿠키·Accept-Language 없이 오고 navigator.language 스크립트도 돌리지 않는다
  it("lang·쿠키·Accept-Language 가 없으면 영어", () => {
    const lang = resolveLang({ query: null, saved: null, locale: firstAcceptLanguage(null) });
    expect(lang).toBe("en");
    expect(translate(lang, "page.title")).toMatch(/^[\x20-\x7e]+$/);
  });
  it("?lang=en 이면 영어", () => {
    expect(resolveLang({ query: "en", saved: null, locale: null })).toBe("en");
  });
});
