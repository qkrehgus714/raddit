import { describe, expect, it } from "vitest";
import { advance, crossings, interp, mergeUpdate, nextFetchDelay, type PlayerState } from "./mapPlayer";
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
