import { describe, expect, it } from "vitest";
import {
  enteredSignal, glideDuration, glideFps, glideFrom, glideAt, growthRate, phaseOf, pulsePeriod, pulseWave, glideTail, rateChanges,
  type Glide,
} from "./mapMotion";

const G = (o: Partial<Glide> = {}): Glide => ({ from: [0, 0], t0: 1000, dur: 10_000, ...o });

describe("glideAt — 등속(선형) 이동", () => {
  it("시작엔 출발점, 끝엔 목표", () => {
    expect(glideAt(G(), [100, 50], 1000)).toEqual({ p: [0, 0], done: false });
    expect(glideAt(G(), [100, 50], 11_000)).toEqual({ p: [100, 50], done: true });
  });
  it("중간은 시간 비율 그대로(이징 없음)", () => {
    expect(glideAt(G(), [100, 50], 3500).p).toEqual([25, 12.5]);
    expect(glideAt(G(), [100, 50], 8500).p).toEqual([75, 37.5]);
  });
  it("같은 시간 간격엔 같은 거리 — 속도가 일정", () => {
    const xs = [1000, 3000, 5000, 7000, 9000, 11_000].map(t => glideAt(G(), [100, 0], t).p[0]);
    const d = xs.slice(1).map((x, i) => x - xs[i]);
    for (const v of d) expect(v).toBeCloseTo(20);
  });
  it("시작 전 시각(시계 되감김)이면 출발점, 끝난 뒤는 목표에 머문다", () => {
    expect(glideAt(G(), [100, 0], 0).p).toEqual([0, 0]);
    expect(glideAt(G(), [100, 0], 99_999)).toEqual({ p: [100, 0], done: true });
  });
  it("길이 0 이하면 바로 목표", () => {
    expect(glideAt(G({ dur: 0 }), [7, 7], 1000)).toEqual({ p: [7, 7], done: true });
  });
});

describe("glideFrom — 이동 중 새 값", () => {
  it("움직이는 중이면 지금 그려진 자리에서 다시 출발(튐 없음)", () => {
    const g = G();
    const now = 6000; // 절반
    const from = glideFrom(g, [100, 0], now);
    expect(from).toEqual([50, 0]);
  });
  it("이동이 없으면 직전 목표에서 출발", () => {
    expect(glideFrom(undefined, [40, 40], 5000)).toEqual([40, 40]);
  });
  it("새 출발점에서 새 목표까지 다시 등속 — 출발 순간 위치가 이어진다", () => {
    const g = G(), now = 6000;
    const from = glideFrom(g, [100, 0], now);
    const g2: Glide = { from, t0: now, dur: 10_000 };
    expect(glideAt(g2, [0, 80], now).p).toEqual(glideAt(g, [100, 0], now).p);
    expect(glideAt(g2, [0, 80], now + 5000).p).toEqual([25, 40]);
  });
});

describe("glideDuration — 다음 갱신 예정까지", () => {
  it("서버 확인 주기(초)를 ms 로", () => {
    expect(glideDuration(90, 60_000)).toBe(90_000);
    expect(glideDuration(120, 60_000)).toBe(120_000);
  });
  it("클라이언트 조회 간격보다 짧게는 잡지 않는다 — 그보다 빨리 새 값을 볼 수 없다", () => {
    expect(glideDuration(30, 60_000)).toBe(60_000);
  });
  it("값이 이상하면 조회 간격, 너무 길면 5분으로 자른다", () => {
    expect(glideDuration(undefined, 60_000)).toBe(60_000);
    expect(glideDuration(Number.NaN, 60_000)).toBe(60_000);
    expect(glideDuration(3600, 60_000)).toBe(300_000);
  });
});

describe("glideFps — 이동 속도에 맞춘 그리기 빈도", () => {
  it("한 번에 0.5px 이하가 되도록, 1~15fps", () => {
    expect(glideFps(0)).toBe(1);
    expect(glideFps(0.3)).toBe(1);
    expect(glideFps(1)).toBe(2);
    expect(glideFps(3.2)).toBe(7);
    expect(glideFps(100)).toBe(15);
  });
});

describe("pulsePeriod — 증가율(%/시) → 맥박 주기(초)", () => {
  it("늘지 않으면 맥박 없음(0)", () => {
    expect(pulsePeriod(0)).toBe(0);
    expect(pulsePeriod(-5)).toBe(0);
    expect(pulsePeriod(Number.NaN)).toBe(0);
  });
  it("거의 안 늘면 6초 가까이, 빨리 늘수록 짧아지고 1.2초 아래로는 안 간다", () => {
    expect(pulsePeriod(0.01)).toBeCloseTo(6, 1);
    expect(pulsePeriod(4)).toBeCloseTo(3);
    expect(pulsePeriod(16)).toBeCloseTo(1.2);
    expect(pulsePeriod(500)).toBe(1.2);
  });
  it("증가율이 클수록 주기가 단조 감소", () => {
    const ps = [0.5, 1, 2, 5, 10, 15].map(pulsePeriod);
    for (let i = 1; i < ps.length; i++) expect(ps[i]).toBeLessThan(ps[i - 1]);
  });
});

describe("pulseWave", () => {
  it("0~1 사이를 주기 T 로 반복", () => {
    expect(pulseWave(0, 2, 0)).toBeCloseTo(0);
    expect(pulseWave(1, 2, 0)).toBeCloseTo(1);
    expect(pulseWave(2, 2, 0)).toBeCloseTo(0);
    expect(pulseWave(0, 2, 0.5)).toBeCloseTo(1);
  });
  it("주기 0 이면 0", () => {
    expect(pulseWave(3, 0, 0.2)).toBe(0);
  });
});

describe("phaseOf", () => {
  it("종목마다 고정된 0~1 값", () => {
    expect(phaseOf("GME")).toBe(phaseOf("GME"));
    expect(phaseOf("GME")).not.toBe(phaseOf("AMC"));
    for (const t of ["A", "NVDA", "TSLA"]) { expect(phaseOf(t)).toBeGreaterThanOrEqual(0); expect(phaseOf(t)).toBeLessThan(1); }
  });
});

describe("growthRate — 최근 약 3시간 언급 증가율", () => {
  const H = 3600, frames = [0, H, 2 * H, 3 * H, 4 * H];
  it("마지막 시각에서 3시간 이상 전인 가장 늦은 프레임과 비교", () => {
    // 4h 시각 기준 → 1h 프레임(3시간 전)과 비교: 10 → 80 은 3시간에 8배 = 시간당 2배(+100%)
    const r = growthRate(frames, [5, 10, 20, 40, 80], 4)!;
    expect(r.hrs).toBe(3);
    expect(r.per).toBeCloseTo(70 / 3);
    expect(r.pct).toBeCloseTo(100);
  });
  it("줄었으면 음수", () => {
    expect(growthRate(frames, [5, 80, 60, 50, 40], 4)!.pct).toBeLessThan(0);
  });
  it("3시간 전 값이 없거나(목록 밖) 0 이면 계산하지 않는다", () => {
    expect(growthRate(frames, [5, null, 20, 40, 80], 4)).toBeNull();
    expect(growthRate(frames, [5, 0, 20, 40, 80], 4)).toBeNull();
  });
  it("지금 값이 없거나 3시간 전 프레임이 없으면 null", () => {
    expect(growthRate(frames, [5, 10, 20, 40, null], 4)).toBeNull();
    expect(growthRate(frames, [5, 10, 20, 40, 80], 2)).toBeNull();
  });
  it("수집 공백이 있으면 실제 시간 차로 나눈다", () => {
    const f = [0, 4 * H]; // 4시간 공백
    const r = growthRate(f, [10, 160], 1)!;
    expect(r.hrs).toBe(4);
    expect(r.pct).toBeCloseTo(100);
  });
});

describe("enteredSignal — 갱신 사이 강·급증 진입", () => {
  it("이전 시각엔 아니었고 새 시각엔 강·급증인 종목", () => {
    const prev = { A: "--w", B: "-uu", C: "---" };
    const next = { A: "--wu", B: "-uus", C: "----", D: "---s" };
    expect(enteredSignal(prev, 2, next, 3).sort()).toEqual(["A", "D"]);
  });
  it("관찰로만 바뀐 건 진입이 아니다", () => {
    expect(enteredSignal({ A: "-" }, 0, { A: "-w" }, 1)).toEqual([]);
  });
  it("같은 인덱스 값 교체(실시간 → 실시간)도 비교한다", () => {
    expect(enteredSignal({ A: "--w" }, 2, { A: "--s" }, 2)).toEqual(["A"]);
  });
});

describe("glideTail (#221)", () => {
  it("출발점 쪽으로 최대 max px 꼬리", () => {
    expect(glideTail([0, 0], [100, 0], 28)).toEqual([[72, 0], [100, 0]]);
  });
  it("max 보다 짧게 움직였으면 출발점까지", () => {
    expect(glideTail([90, 0], [100, 0], 28)).toEqual([[90, 0], [100, 0]]);
  });
  it("거의 안 움직였으면 없음", () => {
    expect(glideTail([5, 5], [5.2, 5], 28)).toBeNull();
  });
});

describe("rateChanges (#221)", () => {
  it("오른 종목과 내린 종목을 나눈다", () => {
    const r = rateChanges(new Map([["A", 3], ["B", 4], ["C", 5]]), new Map([["A", 3.5], ["B", 3.2], ["C", 5.02]]));
    expect([...r.up]).toEqual(["A"]);
    expect([...r.down]).toEqual(["B"]);
  });
  it("새로 들어온 종목은 세지 않는다", () => {
    const r = rateChanges(new Map(), new Map([["A", 3]]));
    expect(r.up.size + r.down.size).toBe(0);
  });
});
