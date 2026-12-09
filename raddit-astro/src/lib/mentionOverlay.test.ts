import { describe, expect, it } from "vitest";
import { alignMentions, signalDetailRange, k3Of, toLineData, type MentionSeriesData } from "./mentionOverlay";

const H = 3600, D = 86_400;
const T0 = Date.UTC(2026, 11, 4, 0, 0, 0) / 1000;

/** 시간별 프레임 n 개, m(i)·b(i) 로 값을 만든다 */
function series(n: number, m: (i: number) => number | null, b: (i: number) => number | null = () => 2, start = T0): MentionSeriesData {
  const t: number[] = [], ms: Array<number | null> = [], bs: Array<number | null> = [];
  for (let i = 0; i < n; i++) { t.push(start + i * H); ms.push(m(i)); bs.push(b(i)); }
  return { t, m: ms, b: bs, K: 2 };
}
const valued = (pts: ReturnType<typeof alignMentions>) => pts.filter(p => "m" in p) as Array<{ time: number; m: number; b: number | null; k: number | null }>;

describe("k3Of", () => {
  it("×3 기준선은 평활 상수 K 를 넣은 3배 — 지도 스파크와 같은 식", () => {
    expect(k3Of(0, 2)).toBe(4);
    expect(k3Of(10, 2)).toBe(34);
  });
});

describe("alignMentions", () => {
  it("이력이 없으면 빈 배열", () => {
    expect(alignMentions({ t: [], m: [], b: [], K: 2 }, [T0, T0 + D], "day")).toEqual([]);
  });

  it("봉이 없으면 빈 배열", () => {
    expect(alignMentions(series(5, () => 3), [], "day")).toEqual([]);
  });

  it("일봉: 봉 구간 안 마지막 스냅샷 값을 그 봉에 둔다", () => {
    const s = series(48, i => i); // 0..47
    const pts = alignMentions(s, [T0, T0 + D], "day");
    expect(pts).toEqual([
      { time: T0, m: 23, b: 2, k: 10 },
      { time: T0 + D, m: 47, b: 2, k: 10 },
    ]);
  });

  it("출력 시각은 봉 시각만 쓴다 — 시간축에 봉 아닌 칸이 끼지 않게", () => {
    const s = series(48, i => i);
    const bars = [T0 + 30 * 60, T0 + D + 30 * 60];
    expect(alignMentions(s, bars, "day").map(p => p.time)).toEqual(bars);
  });

  it("이력 시작 전 봉은 아예 내보내지 않는다", () => {
    const s = series(24, () => 5, () => 2, T0 + 2 * D);
    const bars = [T0, T0 + D, T0 + 2 * D];
    expect(alignMentions(s, bars, "day")).toEqual([{ time: T0 + 2 * D, m: 5, b: 2, k: 10 }]);
  });

  it("5분봉: 직전 정시 스냅샷 값을 이어 받는다", () => {
    const s = series(3, i => [4, 9, 12][i]);
    const bars = Array.from({ length: 24 }, (_, j) => T0 + j * 300); // 00:00 ~ 01:55
    const pts = valued(alignMentions(s, bars, "min"));
    expect(pts.length).toBe(24);
    expect(pts[0].m).toBe(4);   // 00:00
    expect(pts[11].m).toBe(4);  // 00:55
    expect(pts[12].m).toBe(9);  // 01:00
  });

  it("5분봉: 마지막 스냅샷이 3시간 넘게 지나면 더 잇지 않는다", () => {
    const s = series(1, () => 7);
    const bars = [T0, T0 + 2 * H, T0 + 3 * H - 300, T0 + 3 * H, T0 + 4 * H];
    const pts = alignMentions(s, bars, "min");
    expect(valued(pts).map(p => p.time)).toEqual([T0, T0 + 2 * H, T0 + 3 * H - 300]);
    // 끝에서 끊긴 뒤의 빈 봉은 내보내지 않는다
    expect(pts.length).toBe(3);
  });

  it("중간 공백 봉은 값 없는 칸(whitespace)으로 선을 끊는다", () => {
    const t = [T0, T0 + 2 * D];
    const pts = alignMentions({ t, m: [5, 8], b: [2, 2], K: 2 }, [T0, T0 + D, T0 + 2 * D], "day");
    expect(pts).toEqual([
      { time: T0, m: 5, b: 2, k: 10 },
      { time: T0 + D },
      { time: T0 + 2 * D, m: 8, b: 2, k: 10 },
    ]);
  });

  it("그 시각 목록 밖(m=null)이면 그 봉은 값 없는 칸", () => {
    const s = series(3, i => (i === 1 ? null : 6));
    const bars = [T0, T0 + H, T0 + 2 * H];
    const pts = alignMentions(s, bars, "min");
    expect(pts[1]).toEqual({ time: T0 + H });
    expect(pts.length).toBe(3);
  });

  it("평소가 없으면 b·k 는 null", () => {
    const s = series(1, () => 6, () => null);
    expect(alignMentions(s, [T0], "day")).toEqual([{ time: T0, m: 6, b: null, k: null }]);
  });

  it("주말을 건너뛴 일봉: 봉 길이는 하루로 자른다 (금요일 봉에 일요일 값이 들어가지 않게)", () => {
    const fri = T0, mon = T0 + 3 * D;
    const s = series(96, i => i); // 금 00시 ~ 일 23시 + 월 0~23
    const pts = valued(alignMentions(s, [fri, mon], "day"));
    expect(pts[0]).toMatchObject({ time: fri, m: 23 });
    expect(pts[1]).toMatchObject({ time: mon, m: 95 });
  });

  it("마지막 봉은 그 봉 구간 안 최신 값", () => {
    const s = series(30, i => i);
    const pts = valued(alignMentions(s, [T0, T0 + D], "day"));
    expect(pts[1]).toMatchObject({ time: T0 + D, m: 29 });
  });

  it("주봉: 주 안 마지막 스냅샷", () => {
    const s = series(24 * 10, i => i);
    const w = 7 * D;
    const pts = valued(alignMentions(s, [T0, T0 + w], "week"));
    expect(pts.map(p => p.m)).toEqual([7 * 24 - 1, 24 * 10 - 1]);
  });

  it("정렬되지 않은 봉 시각도 오름차순으로 내보낸다", () => {
    const s = series(48, i => i);
    expect(alignMentions(s, [T0 + D, T0], "day").map(p => p.time)).toEqual([T0, T0 + D]);
  });
});

describe("signalDetailRange", () => {
  const now = T0 + 30 * D;
  it("이력 길이를 아직 모르면 5분봉", () => {
    expect(signalDetailRange(null, now)).toBe("min");
  });
  it("이력이 14일 미만이면 5분봉 — 일봉에선 언급이 오른쪽 끝 몇 봉에 몰린다", () => {
    expect(signalDetailRange(now - 5 * D, now)).toBe("min");
    expect(signalDetailRange(now - 14 * D + 1, now)).toBe("min");
  });
  it("이력이 14일 이상 쌓이면 일봉", () => {
    expect(signalDetailRange(now - 14 * D, now)).toBe("day");
  });
});

describe("toLineData", () => {
  // lightweight-charts 는 값 없는 칸을 건너뛰고 앞뒤 점을 잇는다(v5.3 walkLine).
  // 선분 (i−1 → i) 은 점 i−1 의 색으로 그려지므로, 공백 바로 앞 점을 투명하게 해 끊는다.
  const T = (n: number) => T0 + n * D;
  it("공백 없으면 색 지정 없이 값만", () => {
    const pts = [{ time: T(0), m: 1, b: 2, k: 3 }, { time: T(1), m: 4, b: 2, k: 3 }];
    expect(toLineData(pts, p => p.m)).toEqual([{ time: T(0), value: 1 }, { time: T(1), value: 4 }]);
  });
  it("공백 앞 점은 투명 — 공백을 건너는 선분이 보이지 않게", () => {
    const pts = [{ time: T(0), m: 5, b: 2, k: 10 }, { time: T(1) }, { time: T(2), m: 8, b: 2, k: 10 }];
    expect(toLineData(pts, p => p.m)).toEqual([
      { time: T(0), value: 5, color: "transparent" },
      { time: T(2), value: 8 },
    ]);
  });
  it("값이 null 인 점(평소 없음)도 공백으로 본다", () => {
    const pts = [{ time: T(0), m: 5, b: 2, k: 10 }, { time: T(1), m: 6, b: null, k: null }, { time: T(2), m: 8, b: 3, k: 13 }];
    expect(toLineData(pts, p => p.b)).toEqual([
      { time: T(0), value: 2, color: "transparent" },
      { time: T(2), value: 3 },
    ]);
  });
});
