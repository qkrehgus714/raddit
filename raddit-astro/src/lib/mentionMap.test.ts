import { describe, expect, it } from "vitest";
import {
  domainOf, endAnchored, labelCap, linePath, listAt, makeScale, labelCands, placeLabels, ratioCurve, ratioOf, sparkPaths, type LabelPt,
} from "./mentionMap";
import type { MentionHistory } from "./mentionHistory";

const box = { W: 800, H: 500, pad: { l: 44, r: 14, t: 14, b: 32 } };

function hist(over: Partial<MentionHistory> = {}): MentionHistory {
  return {
    frames: [3600, 7200, 10800], baseline: [["7d", 50], ["7d", 51], ["7d", 52]],
    tickers: ["AAA", "BBB", "CCC"],
    m: { AAA: [10, 30, 40], BBB: [50, 60, 62], CCC: [null, 8, 20] },
    b: { AAA: [2, 2, 2.5], BBB: [10, 10, 10], CCC: [null, 0, 0] },
    r: { AAA: [40, 20, 10], BBB: [5, 4, 4], CCC: [null, 90, 30] },
    lv: { AAA: "-uu", BBB: "w--", CCC: "-ws" },
    K: 2, ...over,
  };
}

describe("makeScale", () => {
  it("평소 0 은 로그 축 왼쪽 끝(0.2)에 붙고 NaN 이 없다", () => {
    const s = makeScale({ bMax: 100, mMax: 200 }, box);
    expect(s.x(0)).toBe(s.x(0.2));
    expect(Number.isFinite(s.x(0))).toBe(true);
    expect(s.x(0)).toBe(box.pad.l);
    expect(Number.isFinite(s.y(0))).toBe(true);
  });
  it("값이 커지면 x 는 오른쪽, y 는 위로", () => {
    const s = makeScale({ bMax: 100, mMax: 200 }, box);
    expect(s.x(10)).toBeGreaterThan(s.x(1));
    expect(s.y(100)).toBeLessThan(s.y(10));
    expect(s.y(1)).toBe(box.H - box.pad.b);
  });
});

describe("ratioCurve", () => {
  it("×3 곡선 위 점은 (M+2)/(B+2) ≥ 3, 아래 점은 < 3", () => {
    const s = makeScale({ bMax: 100, mMax: 300 }, box);
    const pts = ratioCurve(3, 2, s);
    expect(pts.length).toBeGreaterThan(10);
    // 곡선 위 화면 좌표를 값으로 되돌리면 비율이 3 이다
    for (const [px, py] of pts) {
      const b = s.bAt(px), m = s.mAt(py);
      expect(ratioOf(m, b, 2)).toBeCloseTo(3, 1);
    }
    // 곡선보다 화면상 위(y 작음)에 있는 점은 비율 ≥ 3
    for (const b of [0.5, 3, 20, 60]) {
      const mOn = 3 * (b + 2) - 2;
      expect(ratioOf(mOn * 1.1, b, 2)).toBeGreaterThanOrEqual(3);
      expect(ratioOf(mOn * 0.9, b, 2)).toBeLessThan(3);
    }
  });
  it("모든 점이 그림 영역 안에 있다", () => {
    const s = makeScale({ bMax: 100, mMax: 300 }, box);
    for (const [px, py] of ratioCurve(10, 2, s)) {
      expect(px).toBeGreaterThanOrEqual(s.X0 - 0.01); expect(px).toBeLessThanOrEqual(s.X1 + 0.01);
      expect(py).toBeGreaterThanOrEqual(s.Y1 - 0.01); expect(py).toBeLessThanOrEqual(s.Y0 + 0.01);
    }
  });
});

describe("placeLabels", () => {
  const overlap = (a: { x: number; y: number; w: number }, b: { x: number; y: number; w: number }) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y - 13 < b.y + 4 && b.y - 13 < a.y + 4;

  it("결과 라벨 박스는 서로 겹치지 않는다(빽빽한 무더기)", () => {
    const pts: LabelPt[] = [];
    for (let i = 0; i < 40; i++) pts.push({ id: "T" + i, x: 300 + (i % 5) * 6, y: 200 + Math.floor(i / 5) * 5, r: 4, prio: 40 - i });
    const out = placeLabels(pts, box);
    const placed = [...out.entries()].filter(([, v]) => v).map(([id, v]) => ({ ...v!, id }));
    expect(placed.length).toBeGreaterThan(0);
    for (let i = 0; i < placed.length; i++)
      for (let j = i + 1; j < placed.length; j++) expect(overlap(placed[i], placed[j])).toBe(false);
  });
  it("우선순위 높은 종목이 먼저 자리를 잡는다", () => {
    const out = placeLabels([
      { id: "LOW", x: 300, y: 200, r: 4, prio: 1 },
      { id: "HIGH", x: 302, y: 201, r: 4, prio: 9 },
    ], box, { max: 1 });
    expect(out.get("HIGH")).not.toBeNull();
    expect(out.get("LOW")).toBeNull();
  });
  it("390 폭에서는 라벨 수 상한이 작다", () => {
    expect(labelCap(390)).toBeLessThan(labelCap(1000));
    const pts: LabelPt[] = [];
    for (let i = 0; i < 30; i++) pts.push({ id: "T" + i, x: 50 + i * 10, y: 30 + i * 9, r: 3, prio: i });
    const narrow = { W: 350, H: 320, pad: { l: 36, r: 8, t: 10, b: 28 } };
    const out = placeLabels(pts, narrow, { max: labelCap(350) });
    expect([...out.values()].filter(Boolean).length).toBeLessThanOrEqual(labelCap(350));
  });
  it("곡선 이름 같은 고정 라벨(blocked)과 겹치지 않는다", () => {
    const blocked = [endAnchored("×3 신호 기준", 380, 204)];
    const out = placeLabels([{ id: "NYT", x: 300, y: 200, r: 4, prio: 1 }], box, { blocked });
    const p = out.get("NYT")!;
    expect(p).not.toBeNull();
    expect(overlap(p, blocked[0])).toBe(false);
  });
  it("라벨은 다른 종목의 점을 덮지 않는다", () => {
    // PWC 오른쪽 자리에 LULU 큰 점이 있다 → PWC 라벨은 다른 자리로
    const dots = [{ id: "LULU", x: 322, y: 196, r: 12 }, { id: "PWC", x: 300, y: 210, r: 8 }];
    const out = placeLabels([{ id: "PWC", x: 300, y: 210, r: 8, prio: 1 }], box, { dots });
    const p = out.get("PWC")!;
    expect(p).not.toBeNull();
    const d = dots[0];
    expect(p.x < d.x + d.r && d.x - d.r < p.x + p.w && p.y - 13 < d.y + d.r && d.y - d.r < p.y + 4).toBe(false);
  });
  it("blocked 는 라벨 수 상한에 세지 않는다", () => {
    const out = placeLabels([{ id: "A", x: 100, y: 100, r: 4, prio: 1 }], box, { max: 1, blocked: [endAnchored("×1", 700, 400)] });
    expect(out.get("A")).not.toBeNull();
  });
  it("라벨은 그림 영역 밖으로 나가지 않는다", () => {
    const out = placeLabels([{ id: "EDGE", x: box.W - 16, y: 20, r: 4, prio: 1 }], box);
    const p = out.get("EDGE")!;
    expect(p).not.toBeNull();
    expect(p.x + p.w).toBeLessThanOrEqual(box.W);
    expect(p.y - 13).toBeGreaterThanOrEqual(0);
  });
});

describe("listAt / domainOf", () => {
  it("관찰(w)·없음(-) 은 빼고 강·급증만, 배수 큰 순", () => {
    const h = hist();
    expect(listAt(h, 0)).toEqual([]);
    expect(listAt(h, 1).map(x => x.ticker)).toEqual(["AAA"]);
    const last = listAt(h, 2);
    expect(last.map(x => x.ticker)).toEqual(["CCC", "AAA"]); // CCC (22/2=11) > AAA (42/4.5=9.3)
    expect(last[0]).toMatchObject({ ticker: "CCC", m: 20, b: 0, rank: 30, level: "strong" });
    expect(last[0].ratio).toBeCloseTo(11);
  });
  it("축 범위는 데이터 최대값으로, 비면 기본값", () => {
    expect(domainOf(hist())).toEqual({ bMax: 10, mMax: 62 });
    const e = hist({ frames: [], tickers: [], m: {}, b: {}, r: {}, lv: {}, baseline: [] });
    expect(domainOf(e)).toEqual({ bMax: 1, mMax: 10 });
  });
});

describe("sparkPaths", () => {
  it("null 구간에서 선을 끊는다", () => {
    const p = sparkPaths([null, 8, 20, null, 5], [null, 0, 0, null, 1], 2, 100, 50);
    expect(p.m.match(/M/g)!.length).toBe(2);
    expect(p.m).not.toContain("NaN");
    expect(p.k.match(/M/g)!.length).toBe(2);
  });
  it("값이 하나도 없으면 빈 경로", () => {
    expect(sparkPaths([null, null], [null, null], 2, 100, 50)).toMatchObject({ m: "", b: "", k: "" });
  });
});

describe("linePath", () => {
  it("최저가는 아래, 최고가는 위 끝에 닿는다", () => {
    const d = linePath([10, 20, 15], 100, 40);
    expect(d).toBe("M3.0,37.0L50.0,3.0L97.0,20.0");
  });
  it("값이 모두 같아도 NaN 이 없고, 2개 미만이면 빈 경로", () => {
    expect(linePath([5, 5], 100, 40)).not.toContain("NaN");
    expect(linePath([5], 100, 40)).toBe("");
  });
});

describe("labelCands — 이름 붙은 점이 적으면 언급 상위에 흐린 이름 (점검 D4)", () => {
  const p = (tk: string, m: number, lv: string | null = null, sig = false) => ({ tk, m, lv, sig, ratio: 1 });
  it("신호·관찰이 3개 이상이면 그것만", () => {
    const r = labelCands([p("A", 5, "surge", true), p("B", 4, "watch"), p("C", 3, "watch"), p("D", 99)], null, false);
    expect(r.map(c => c.tk)).toEqual(["A", "B", "C"]);
    expect(r.every(c => !c.faint)).toBe(true);
  });
  it("3개 미만이면 나머지 중 언급 상위 5개를 흐리게 더한다", () => {
    const pts = [p("S", 5, "surge", true), ...["a", "b", "c", "d", "e", "f", "g"].map((tk, i) => p(tk, 10 + i))];
    const r = labelCands(pts, null, false);
    expect(r.filter(c => !c.faint).map(c => c.tk)).toEqual(["S"]);
    expect(r.filter(c => c.faint).map(c => c.tk)).toEqual(["g", "f", "e", "d", "c"]);
  });
  it("흐린 이름은 신호·선택보다 우선순위가 낮다", () => {
    const r = labelCands([p("S", 1, "surge", true), p("big", 500)], "S", true);
    const s = r.find(c => c.tk === "S")!, b = r.find(c => c.tk === "big")!;
    expect(s.prio).toBeGreaterThan(b.prio);
  });
  it("좁은 화면은 관찰을 세지 않고, 흐린 이름은 3개까지", () => {
    const r = labelCands([p("W1", 5, "watch"), p("W2", 5, "watch"), p("W3", 5, "watch"), p("x", 9)], null, true);
    expect(r.map(c => c.tk)).toEqual(["x", "W1", "W2"]);
    expect(r.every(c => c.faint)).toBe(true);
  });
});
