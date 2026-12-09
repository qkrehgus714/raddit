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
  // 리셋(.mini-chart table, 명시도 0-1-1)이 이기려면 table 에 0 이 아닌 min-width 를 주는 규칙이
  // 그보다 약해야 한다. lightweight-charts 내부 table 에는 class 가 없으므로, 목록 표 전용
  // class(list-table·sig-table)로 한정된 규칙과 맨 `table`(0-0-1)만 허용한다.
  it("table 에 0 이 아닌 min-width 를 주는 규칙은 리셋보다 약하거나 목록 표 전용이다", () => {
    const offenders = selectorsFor(/min-width:(?!\s*0[;\s}])/)
      .filter((s) => /(^|[\s>+~])table\b/.test(s))
      .filter((s) => s !== "table" && !/table\.(list-table|sig-table)\b/.test(s));
    expect(offenders).toEqual([]);
  });
});
