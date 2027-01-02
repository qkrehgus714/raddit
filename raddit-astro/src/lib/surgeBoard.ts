/**
 * 첫 화면 급증 칸에 놓을 종목. 신호 탭의 등급·순서를 그대로 쓰고 새로 점수를 매기지 않는다.
 * '단어 티커' 꼬리표가 붙는 종목은 이 칸에서만 뺀다. 신호 탭에는 남으므로 뺀 수(words)를 화면에 밝힌다.
 */
export const SURGE_BOARD_MAX = 5;

export function boardSurges<T extends { level: string; flags: readonly string[] }>(items: T[]): { top: T[]; total: number; words: number; watch: number } {
  const all = items.filter(i => i.level === "strong" || i.level === "surge");
  const shown = all.filter(i => !i.flags.includes("word_ticker"));
  return { top: shown.slice(0, SURGE_BOARD_MAX), total: shown.length, words: all.length - shown.length, watch: items.length - all.length };
}

/** 비교 대상이 무엇인지. 출처가 바뀌었거나 평소 기록이 모자라면 "평소"라고 부르지 않는다. */
export function boardBasis(sourceId: string | null | undefined, mode: string | null | undefined): "usual" | "day" | "tradestie" {
  if (sourceId === "tradestie") return "tradestie";
  return mode === "24h" || mode === "mixed" ? "day" : "usual";
}
