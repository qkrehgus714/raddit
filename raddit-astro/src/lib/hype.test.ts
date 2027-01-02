import { describe, expect, it } from "vitest";
import { gaugeDeg, gaugeValue, mentionTotals, rankMove, SORT_KEYS, sortRows, stars } from "./hype";

const rows = [
  { ticker: "AAA", rank: 3, rank_24h_ago: 9, price: 2, chg: -1, bidAskPct: 40, mentions: 10, mentions_24h_ago: 4, upvotes: 5, vol: 100 },
  { ticker: "BBB", rank: 1, rank_24h_ago: 1, price: 4, chg: 3, bidAskPct: null, mentions: 30, mentions_24h_ago: 30, upvotes: 2, vol: 50 },
  { ticker: "CCC", rank: 2, rank_24h_ago: null, price: null, chg: 0.5, bidAskPct: 70, mentions: 20, mentions_24h_ago: null, upvotes: 9, vol: 70 },
];

describe("정렬 컨트롤 — 예전 표의 모든 열", () => {
  it("순위·종목·가격·등락·호가·언급·업보트·순위변동·거래량을 모두 고를 수 있다", () => {
    expect([...SORT_KEYS]).toEqual(["rank", "ticker", "price", "chg", "bidask", "mentions", "upvotes", "move", "vol"]);
  });
  it.each([
    ["mentions", -1, ["BBB", "CCC", "AAA"]],
    ["rank", 1, ["BBB", "CCC", "AAA"]],
    ["ticker", 1, ["AAA", "BBB", "CCC"]],
    ["price", -1, ["BBB", "AAA", "CCC"]],
    ["chg", -1, ["BBB", "CCC", "AAA"]],
    ["bidask", -1, ["CCC", "AAA", "BBB"]],
    ["upvotes", -1, ["CCC", "AAA", "BBB"]],
    ["move", -1, ["CCC", "AAA", "BBB"]], // 신규(24h 전 순위 없음)는 맨 위
    ["vol", -1, ["AAA", "CCC", "BBB"]],
  ] as const)("%s %d", (key, dir, want) => {
    expect(sortRows(rows, key, dir).map(r => r.ticker)).toEqual(want);
  });
  it("원본 배열을 바꾸지 않는다", () => {
    const before = rows.map(r => r.ticker);
    sortRows(rows, "ticker", -1);
    expect(rows.map(r => r.ticker)).toEqual(before);
  });
});

describe("순위변동 표시", () => {
  it("오름·내림·같음·신규", () => {
    expect(rankMove({ rank: 3, rank_24h_ago: 9 })).toEqual({ cls: "up", txt: "▲6" });
    expect(rankMove({ rank: 9, rank_24h_ago: 3 })).toEqual({ cls: "down", txt: "▼6" });
    expect(rankMove({ rank: 1, rank_24h_ago: 1 })).toEqual({ cls: "flat", txt: "—" });
    expect(rankMove({ rank: 1, rank_24h_ago: null }).cls).toBe("new");
  });
});

describe("하이프 게이지", () => {
  it("24시간 전 값이 없는 종목은 비교에서 빼고 합계에는 넣는다", () => {
    expect(mentionTotals(rows)).toEqual({ now: 40, prev: 34, tracked: 60 });
  });
  it("같으면 가운데, 두 배면 3/4, 절반이면 1/4", () => {
    expect(gaugeValue(10, 10)).toBe(0.5);
    expect(gaugeValue(20, 10)).toBeCloseTo(0.75);
    expect(gaugeValue(5, 10)).toBeCloseTo(0.25);
  });
  it("끝에 붙지 않게 자르고, 비교할 값이 없으면 가운데", () => {
    expect(gaugeValue(1e6, 1)).toBe(0.96);
    expect(gaugeValue(1, 1e6)).toBe(0.04);
    expect(gaugeValue(0, 10)).toBe(0.5);
    expect(gaugeValue(10, 0)).toBe(0.5);
  });
  it("각도는 -90..90", () => {
    expect(gaugeDeg(0.5)).toBe(0);
    expect(gaugeDeg(1)).toBe(90);
    expect(gaugeDeg(0)).toBe(-90);
  });
});

describe("별 등급", () => {
  it("강 ★★★ · 급증 ★★☆ · 관찰 ★☆☆", () => {
    expect(stars("strong")).toBe("★★★");
    expect(stars("surge")).toBe("★★☆");
    expect(stars("watch")).toBe("★☆☆");
    expect(stars(null)).toBe("");
  });
});
