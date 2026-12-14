import { describe, expect, it } from "vitest";
import { advance, crossings, onlyTickers, remapPos, sameLive, interp, mergeUpdate, nextFetchDelay, withLive, type LiveSnap, type PlayerState } from "./mapPlayer";
import type { MentionHistory } from "./mentionHistory";

const S = (o: Partial<PlayerState> = {}): PlayerState => ({ pos: 0, playing: true, speed: 1, reduced: false, follow: false, ...o });

describe("advance", () => {
  it("재생 중이면 속도·프레임 시간만큼 나아간다", () => {
    expect(advance(S(), 1.1, 72).pos).toBeCloseTo(1);
    expect(advance(S({ speed: 4 }), 1.1, 72).pos).toBeCloseTo(4);
    expect(advance(S({ speed: 0.5 }), 2.2, 72).pos).toBeCloseTo(1);
  });
  it("끝에서 멈추고 playing=false, follow=true", () => {
    const s = advance(S({ pos: 70.5 }), 10, 72);
    expect(s).toMatchObject({ pos: 71, playing: false, follow: true });
  });
  it("멈춤이면 그대로", () => {
    const s = S({ pos: 3.3, playing: false });
    expect(advance(s, 5, 72)).toBe(s);
  });
  it("reduced 면 움직이지 않고 pos 는 정수", () => {
    const s = advance(S({ pos: 3.6, reduced: true }), 5, 72);
    expect(s.pos).toBe(4);
    expect(s.playing).toBe(false);
  });
  it("프레임이 1개 이하면 0 에 고정", () => {
    expect(advance(S({ pos: 0 }), 5, 1)).toMatchObject({ pos: 0, playing: false });
  });
});

describe("interp", () => {
  it("양쪽 있으면 선형 보간, 불투명", () => {
    expect(interp([0, 0], [10, 20], 0.5)).toEqual({ p: [5, 10], opacity: 1 });
  });
  it("한쪽이 null 이면 있는 쪽 위치에서 페이드", () => {
    expect(interp([4, 4], null, 0.25)).toEqual({ p: [4, 4], opacity: 0.75 });
    expect(interp(null, [8, 8], 0.25)).toEqual({ p: [8, 8], opacity: 0.25 });
  });
  it("둘 다 null 이면 안 그린다", () => {
    expect(interp(null, null, 0.5)).toEqual({ p: null, opacity: 0 });
  });
});

describe("crossings", () => {
  const lv = { AAA: "--us", BBB: "-uuu", CCC: "ww--", DDD: "-w-s" };
  it("한 칸 전진에서 강·급증으로 새로 들어온 종목만", () => {
    expect(crossings(lv, 0, 1)).toEqual(["BBB"]);
    expect(crossings(lv, 1, 2)).toEqual(["AAA"]);
    expect(crossings(lv, 2, 3)).toEqual(["DDD"]); // AAA 는 u→s 승급이라 새로 넘은 게 아니다
  });
  it("관찰(w)로 들어온 것은 아니다", () => {
    expect(crossings({ X: "-w" }, 0, 1)).toEqual([]);
  });
  it("2칸 점프·역방향은 빈 배열", () => {
    expect(crossings(lv, 0, 2)).toEqual([]);
    expect(crossings(lv, 2, 1)).toEqual([]);
  });
});

describe("mergeUpdate", () => {
  const H = (frames: number[]): MentionHistory => ({
    frames, baseline: frames.map(() => ["7d", 60] as ["7d", number]), tickers: [], m: {}, b: {}, r: {}, lv: {}, K: 2,
  });
  it("같은 마지막 ts → none, 기존 데이터 유지", () => {
    const old = H([1, 2, 3]);
    const u = mergeUpdate(old, H([1, 2, 3]));
    expect(u.step).toBe("none");
    expect(u.data).toBe(old);
  });
  it("한 시간 뒤(새 프레임이 하나 붙음) → one", () => {
    expect(mergeUpdate(H([3600, 7200]), H([3600, 7200, 10800])).step).toBe("one");
    // 72개 창이 밀려 첫 프레임이 빠져도 one
    expect(mergeUpdate(H([3600, 7200]), H([7200, 10800])).step).toBe("one");
  });
  it("두 칸 이상 건너뛰거나 처음이면 jump", () => {
    expect(mergeUpdate(H([3600, 7200]), H([3600, 7200, 10800, 14400])).step).toBe("jump");
    expect(mergeUpdate(null, H([3600])).step).toBe("jump");
    expect(mergeUpdate(H([]), H([3600])).step).toBe("jump");
  });
  it("새 응답이 비었거나 더 오래된 것이면 none", () => {
    expect(mergeUpdate(H([3600]), H([])).step).toBe("none");
    expect(mergeUpdate(H([7200]), H([3600])).step).toBe("none");
  });
});

describe("nextFetchDelay", () => {
  it("다음 정시 + 여유 분까지 남은 ms", () => {
    const t = Date.UTC(2026, 11, 9, 3, 10, 0); // 03:10
    expect(nextFetchDelay(t, 6)).toBe(56 * 60_000); // 04:06
    expect(nextFetchDelay(Date.UTC(2026, 11, 9, 3, 2, 0), 6)).toBe(4 * 60_000); // 03:06
  });
});

describe("withLive", () => {
  const base = (): MentionHistory => ({
    frames: [3600, 7200], baseline: [["7d", 60], ["7d", 61]], tickers: ["AAA", "BBB"],
    m: { AAA: [10, 20], BBB: [5, null] }, b: { AAA: [2, 2], BBB: [1, null] }, r: { AAA: [3, 2], BBB: [9, null] },
    lv: { AAA: "-u", BBB: "w-" }, K: 2,
  });
  const live = (ts: number, m: LiveSnap["m"]): LiveSnap => ({ ts, changed_at: ts, m });

  it("이력 뒤에 실시간 프레임을 붙인다 (없는 종목은 null, 등급 '-')", () => {
    const h = withLive(base(), [live(7500, { AAA: [30, 2.1, 1, "s"] })]);
    expect(h.frames).toEqual([3600, 7200, 7500]);
    expect(h.m.AAA).toEqual([10, 20, 30]);
    expect(h.b.AAA).toEqual([2, 2, 2.1]);
    expect(h.r.AAA).toEqual([3, 2, 1]);
    expect(h.lv.AAA).toBe("-us");
    expect(h.m.BBB).toEqual([5, null, null]);
    expect(h.lv.BBB).toBe("w--");
    expect(h.baseline[2]).toEqual(["7d", 61]);
  });
  it("이력에 없던 신호 종목은 새 종목으로 들어오고, 신호 아닌 낯선 종목은 넣지 않는다", () => {
    const h = withLive(base(), [live(7500, { NEW: [12, 0, 5, "u"], ZZZ: [4, 1, 50, "-"] })]);
    expect(h.tickers).toEqual(["AAA", "BBB", "NEW"]);
    expect(h.m.NEW).toEqual([null, null, 12]);
    expect(h.lv.NEW).toBe("--u");
    expect(h.m.ZZZ).toBeUndefined();
  });
  it("이력 마지막보다 오래된 실시간은 버린다(정시 이력이 막 들어온 경우)", () => {
    const b = base();
    expect(withLive(b, [live(7200, {}), live(7000, {})])).toBe(b);
  });
  it("실시간 두 개면 둘 다 순서대로 붙는다(이동 애니메이션 시작점)", () => {
    const h = withLive(base(), [live(7400, { AAA: [25, 2, 1, "u"] }), live(7500, { AAA: [30, 2, 1, "s"] })]);
    expect(h.frames).toEqual([3600, 7200, 7400, 7500]);
    expect(h.m.AAA).toEqual([10, 20, 25, 30]);
    expect(crossings(h.lv, 2, 3)).toEqual([]); // u→s 는 새 진입 아님
  });
  it("원본을 바꾸지 않는다", () => {
    const b = base();
    withLive(b, [live(7500, { AAA: [30, 2, 1, "s"] })]);
    expect(b.frames).toEqual([3600, 7200]);
    expect(b.m.AAA).toEqual([10, 20]);
  });
});

describe("remapPos", () => {
  const H = 3600;
  it("이력이 바뀌어도 보던 시각을 그대로 가리킨다", () => {
    expect(remapPos([0, H, 2 * H, 3 * H], [H, 2 * H, 3 * H, 4 * H], 2)).toBe(1);
    expect(remapPos([0, H, 2 * H], [0, H, 2 * H], 1.4)).toBe(1.4);
    // 두 칸 건너뛴 교체(jump)도 같은 ts 를 찾는다
    expect(remapPos([0, H, 2 * H, 3 * H], [2 * H, 3 * H, 4 * H, 5 * H], 3)).toBe(1);
  });
  it("보던 시각이 창 밖으로 밀렸으면 가장 가까운 시각", () => {
    expect(remapPos([0, H, 2 * H], [2 * H, 3 * H, 4 * H], 0)).toBe(0);
    expect(remapPos([0, 5 * H], [0, 2 * H, 4 * H, 6 * H], 1)).toBe(2);
  });
  it("빈 배열이면 0", () => {
    expect(remapPos([], [0, H], 0)).toBe(0);
    expect(remapPos([0, H], [], 1)).toBe(0);
  });
});

describe("sameLive", () => {
  it("언급·기준선·순위·등급 중 하나라도 다르면 다르다", () => {
    const a = { ts: 1, changed_at: 1, m: { A: [5, 1, 3, "w"] as [number, number, number | null, string] } };
    expect(sameLive(a, { ...a, ts: 2 })).toBe(true);
    expect(sameLive(a, { ...a, m: { A: [5, 1.5, 3, "w"] } })).toBe(false);
    expect(sameLive(a, { ...a, m: { A: [5, 1, 3, "s"] } })).toBe(false);
    expect(sameLive(a, { ...a, m: { ...a.m, B: [5, 1, 3, "-"] } })).toBe(false);
  });
});

describe("onlyTickers — 지도 '소형주만' 보기 (F1)", () => {
  const h: MentionHistory = {
    frames: [1, 2], baseline: [["24h", 0], ["24h", 0]], tickers: ["BIG", "SML", "LIV"], K: 2, small: ["SML"],
    m: { BIG: [100, 100], SML: [5, 9], LIV: [null, 20] }, b: { BIG: [90, 90], SML: [1, 1], LIV: [null, 2] },
    r: { BIG: [1, 1], SML: [80, 70], LIV: [null, 30] }, lv: { BIG: "--", SML: "-w", LIV: "-u" },
  };
  it("고른 종목만 남기고 프레임·기준선은 그대로", () => {
    const o = onlyTickers(h, new Set(["SML"]));
    expect(o.tickers).toEqual(["SML"]);
    expect(Object.keys(o.m)).toEqual(["SML"]);
    expect(o.lv).toEqual({ SML: "-w" });
    expect(o.frames).toBe(h.frames);
  });
  it("원본은 바꾸지 않는다", () => {
    onlyTickers(h, new Set(["SML"]));
    expect(h.tickers).toEqual(["BIG", "SML", "LIV"]);
  });
});
