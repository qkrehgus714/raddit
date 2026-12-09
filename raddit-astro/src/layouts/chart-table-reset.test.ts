import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// lightweight-charts 는 차트 내부를 <table> 로 그린다. 목록용 전역 `table { min-width: 900px }` 가
// 새어 들어가면 좁은 컨테이너에서 캔버스 칸이 오른쪽으로 밀려 보이지 않는다 (#92 스크리너 미니 차트).
const css = readFileSync(new URL("./Layout.astro", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function selectorsFor(declaration: RegExp): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (declaration.test(m[2])) out.push(...m[1].split(",").map((s) => s.trim()));
  }
  return out;
}

describe("차트 컨테이너의 내부 table 리셋", () => {
  it.each([".chart-canvas", ".mini-chart"])("%s 안의 table 은 min-width 0", (container) => {
    expect(selectorsFor(/min-width:\s*0/)).toContain(`${container} table`);
  });
  it.each([".chart-canvas", ".mini-chart"])("%s 안의 td 는 패딩 0", (container) => {
    expect(selectorsFor(/padding:\s*0;/)).toContain(`${container} td`);
  });
});
