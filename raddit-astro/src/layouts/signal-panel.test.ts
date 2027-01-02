import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 오너 요청 (#211): 신호 탭 오른쪽 "지금 신호" 목록은 옆 언급 지도와 정확히 같은 높이,
// 내용은 패널 안에서 스크롤(휠·터치·스크롤바). 모바일(쌓임)에서는 적당한 max-height 로 안에서 스크롤.
const src = readFileSync(new URL("./Layout.astro", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const css = src.slice(src.indexOf("<style"), src.indexOf("</style>"));

/** 최상위(미디어 쿼리 밖) 규칙에서 선택자의 선언을 모은다 */
function decls(text: string, selector: string): string {
  let out = "";
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].split(",").map(s => s.trim()).includes(selector)) out += m[2] + ";";
  }
  return out.replace(/\s+/g, " ");
}
function mediaBlock(query: RegExp): string {
  const i = css.search(query);
  expect(i, String(query)).toBeGreaterThan(-1);
  let depth = 0, j = css.indexOf("{", i);
  const start = j;
  for (; j < css.length; j++) {
    if (css[j] === "{") depth++;
    else if (css[j] === "}" && --depth === 0) break;
  }
  return css.slice(start + 1, j);
}

describe("신호 목록 패널 — 지도와 같은 높이, 안에서 스크롤", () => {
  const top = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");

  it("그리드 행 높이는 지도가 정하고 패널은 늘어나 맞춘다(위·아래 정렬)", () => {
    expect(decls(top, ".sgrid")).toMatch(/align-items:\s*stretch/);
    expect(decls(top, ".sig-panel")).toMatch(/position:\s*relative/);
  });
  it("패널 내용은 절대 위치라 지도보다 길어지지 않는다", () => {
    const d = decls(top, ".sig-panel-in");
    expect(d).toMatch(/position:\s*absolute/);
    expect(d).toMatch(/inset:\s*0/);
    expect(d).toMatch(/flex-direction:\s*column/);
  });
  it("목록이 남은 높이를 채우고 안에서 세로 스크롤한다", () => {
    const d = decls(top, ".sig-scroll");
    expect(d).toMatch(/overflow-y:\s*auto/);
    expect(d).toMatch(/min-height:\s*0/);
    expect(d).toMatch(/flex:\s*1/);
    expect(d).not.toMatch(/touch-action:\s*none/);
  });
  it("좁은 화면(쌓임)에서는 정적 배치 + max-height 로 안에서 스크롤", () => {
    const m = mediaBlock(/@media\s*\(max-width:\s*1080px\)/);
    expect(decls(m, ".sig-panel-in")).toMatch(/position:\s*static/);
    expect(decls(m, ".sig-scroll")).toMatch(/max-height:/);
  });
});
