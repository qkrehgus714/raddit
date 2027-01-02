import { describe, expect, it } from "vitest";
import { alignEstimate, alignMentions, overlayReadable, signalDetailRange, k3Of, toLineData, type MentionSeriesData } from "./mentionOverlay";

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

describe("alignMentions — 공통", () => {
  it("이력이 없으면 빈 배열", () => {
    expect(alignMentions({ t: [], m: [], b: [], K: 2 }, [T0, T0 + D], "day")).toEqual([]);
  });

  it("봉이 없으면 빈 배열", () => {
    expect(alignMentions(series(5, () => 3), [], "day")).toEqual([]);
  });
});

describe("alignMentions — 5분봉", () => {
  it("5분봉: 직전 정시 스냅샷 값을 이어 받는다", () => {
    const s = series(3, i => [4, 9, 12][i]);
    const bars = Array.from({ length: 24 }, (_, j) => T0 + j * 300); // 00:00 ~ 01:55
    const pts = valued(alignMentions(s, bars, "min"));
    expect(pts.length).toBe(24);
    expect(pts[0].m).toBe(4);   // 00:00
    expect(pts[11].m).toBe(4);  // 00:55
    expect(pts[12].m).toBe(9);  // 01:00
  });

  it("5분봉: 마지막 스냅샷 값은 다음 정시 전까지 최신 봉으로 이어진다 — 굴러가는 24시간 값은 그때까지 현재값", () => {
    const s = series(1, () => 7);
    const bars = [T0, T0 + 300, T0 + H - 300];
    expect(valued(alignMentions(s, bars, "min")).map(p => p.time)).toEqual(bars);
  });

  it("5분봉: 다음 정시 스냅샷이 수집·캐시로 늦게 와도 최신 봉까지 잇는다 — 정시 뒤 20분까지", () => {
    const s = series(1, () => 7);
    const bars = [T0, T0 + H, T0 + H + 15 * 60];
    expect(valued(alignMentions(s, bars, "min")).map(p => p.time)).toEqual(bars);
  });

  it("5분봉: 다음 정시 뒤 20분이 지나도 스냅샷이 없으면 빠진 정시 — 끝에서도 더 잇지 않는다", () => {
    const s = series(1, () => 7);
    const bars = [T0, T0 + 300, T0 + H + 25 * 60, T0 + 2 * H];
    const pts = alignMentions(s, bars, "min");
    expect(pts).toEqual([{ time: T0, m: 7, b: 2, k: 10 }, { time: T0 + 300, m: 7, b: 2, k: 10 }]);
  });

  it("5분봉: 가운데 빠진 정시는 늦음 여유 없이 빈 칸 — 다음 스냅샷이 이미 있으면", () => {
    const s = { t: [T0, T0 + 2 * H], m: [4, 9], b: [2, 2], K: 2 };
    const pts = alignMentions(s, [T0, T0 + H, T0 + H + 300, T0 + 2 * H], "min");
    expect(pts.map(p => "m" in p)).toEqual([true, false, false, true]);
  });

  it("5분봉: AVGO 18:00~19:37 KST — 선은 18:00 봉부터 최신 봉(19:37)까지, 19:00 뒤는 19:00 값으로 평평하게", () => {
    const S9 = T0 + 9 * H; // 18:00 KST
    const s = { t: [S9 - H, S9, S9 + H], m: [210, 217, 219], b: [19, 19, 19], K: 2 };
    const bars = Array.from({ length: 20 }, (_, j) => S9 + j * 300).concat(S9 + H + 37 * 60 + 45);
    const pts = valued(alignMentions(s, bars, "min"));
    expect(pts[0]).toMatchObject({ time: S9, m: 217 });
    expect(pts.find(p => p.time === S9 + H)?.m).toBe(219);
    expect(pts.at(-1)).toMatchObject({ time: S9 + H + 37 * 60 + 45, m: 219 });
    expect(pts.length).toBe(21);
    expect(pts.find(p => p.time === S9 + 55 * 60)?.m).toBe(217); // 바뀌는 건 19:00 봉에서
  });

  it("5분봉: 정시 스냅샷이 빠진 시간은 빈 칸 — 앞 값을 이어 붙이지 않는다", () => {
    const s = { t: [T0, T0 + 2 * H], m: [4, 9], b: [2, 2], K: 2 };
    const bars = Array.from({ length: 25 }, (_, j) => T0 + j * 300); // 00:00 ~ 02:00
    const pts = alignMentions(s, bars, "min");
    expect(valued(pts).map(p => p.time)).toEqual([...Array.from({ length: 12 }, (_, j) => T0 + j * 300), T0 + 2 * H]);
    expect(pts[12]).toEqual({ time: T0 + H });
    expect(pts.length).toBe(25);
  });

  it("5분봉: 스냅샷은 그 시각을 담은 봉에 붙는다 — 봉 시작이 정시가 아니어도", () => {
    const s = { t: [T0, T0 + H], m: [4, 9], b: [2, 2], K: 2 };
    const bars = [T0 + H - 120, T0 + H + 180];
    const pts = alignMentions(s, bars, "min");
    expect(pts[0]).toEqual({ time: T0 + H - 120, m: 9, b: 2, k: 10 }); // 01:00 스냅샷은 00:58 봉에
  });

  it("그 시각 목록 밖(m=null)이면 그 봉은 값 없는 칸", () => {
    const s = series(3, i => (i === 1 ? null : 6));
    const pts = alignMentions(s, [T0, T0 + H, T0 + 2 * H], "min");
    expect(pts[1]).toEqual({ time: T0 + H });
    expect(pts.length).toBe(3);
  });
});

// 일·주·월·년 봉 값 = 그 봉 마지막 거래일 장 마감(16:00 ET) 시각의 24시간 언급.
// 2026-12-04 는 금요일, 12월은 EST(UTC−5) 라 마감 = 21:00 UTC. 일봉 시각은 개장(14:30 UTC).
describe("alignMentions — 일·주봉은 장 마감 값", () => {
  const OPEN = 14 * H + 30 * 60, CLOSE = 21 * H;
  const FRI = T0 + OPEN, MON = T0 + 3 * D + OPEN, TUE = T0 + 4 * D + OPEN;

  it("일봉 값은 그 날 장 마감 스냅샷 — 다음 날 아침 값이 아니라", () => {
    const s = series(48, i => i); // 12-04 00시 ~ 12-05 23시
    expect(alignMentions(s, [FRI], "day")).toEqual([{ time: FRI, m: 21, b: 2, k: 10 }]);
  });

  it("금요일 봉에 주말 값이 들어가지 않는다 (V 자 하락의 원인)", () => {
    // 금요일 마감 20회, 토요일 내내 1회로 떨어진다
    const s = series(24 * 4, i => (i <= 21 ? 20 : i < 72 ? 1 : 9));
    const pts = valued(alignMentions(s, [FRI, MON], "day"));
    expect(pts.map(p => p.m)).toEqual([20, 9]);
  });

  it("마감 전인 오늘 봉은 그리지 않는다 — 진행 중 값을 완성된 값처럼 보이지 않게", () => {
    const s = series(19, () => 5); // 12-04 00~18시, 마감(21시) 전
    expect(alignMentions(s, [FRI], "day")).toEqual([]);
  });

  it("이력 시작 전에 마감한 봉은 내보내지 않는다", () => {
    const s = series(24, () => 5, () => 2, T0 + 2 * H); // 12-04 02시부터
    const THU = FRI - D;
    expect(alignMentions(s, [THU, FRI], "day").map(p => p.time)).toEqual([FRI]);
  });

  it("마감 정시 스냅샷이 빠지면 2시간 안의 직전 값, 그보다 오래면 빈 칸", () => {
    const t = [T0 + 19 * H, T0 + 3 * D + 18 * H, T0 + 4 * D + 21 * H];
    const s = { t, m: [7, 8, 9], b: [2, 2, 2], K: 2 };
    expect(alignMentions(s, [FRI, MON, TUE], "day")).toEqual([
      { time: FRI, m: 7, b: 2, k: 10 },
      { time: MON },
      { time: TUE, m: 9, b: 2, k: 10 },
    ]);
  });

  it("마감 시각에 목록 밖(m=null)이면 빈 칸", () => {
    const s = series(24 * 5, i => (i === 3 * 24 + 21 ? null : 4));
    const pts = alignMentions(s, [FRI, MON, TUE], "day");
    expect(pts[1]).toEqual({ time: MON });
  });

  it("평소가 없으면 b·k 는 null", () => {
    const s = series(22, () => 6, () => null);
    expect(alignMentions(s, [FRI], "day")).toEqual([{ time: FRI, m: 6, b: null, k: null }]);
  });

  it("서머타임(EDT)엔 마감이 20:00 UTC", () => {
    const J0 = Date.UTC(2026, 6, 1, 0, 0, 0) / 1000; // 2026-07-01 수요일
    const s = series(24, i => i, () => 2, J0);
    expect(valued(alignMentions(s, [J0 + 13 * H + 30 * 60], "day"))[0].m).toBe(20);
  });

  it("주봉 값은 그 주 마지막 평일(금) 마감", () => {
    const MON_PREV = T0 - 4 * D + OPEN; // 11-30 월
    const s = series(24 * 6, i => i, () => 2, T0 - 4 * D); // 11-30 00시 ~ 12-05 23시
    const pts = valued(alignMentions(s, [MON_PREV, MON], "week"));
    expect(pts).toEqual([{ time: MON_PREV, m: 4 * 24 + 21, b: 2, k: 10 }]);
  });

  it("진행 중인 주봉은 그리지 않는다 — 야후가 붙이는 실시간 봉(수 21:00:01)이 있어도", () => {
    const WK_PREV = Date.UTC(2026, 10, 30, 5) / 1000, WK = Date.UTC(2026, 11, 7, 5) / 1000;
    const LIVE = Date.UTC(2026, 11, 9, 21, 0, 1) / 1000;
    const s = series(24 * 10, () => 5, () => 2, Date.UTC(2026, 11, 1) / 1000); // 12-01 ~ 12-10
    const pts = valued(alignMentions(s, [WK_PREV, WK, LIVE], "week"));
    expect(pts.map(p => p.time)).toEqual([WK_PREV]);
  });

  it("진행 중인 월봉은 그리지 않는다 — 12월 봉은 12-31 마감 전까지 빈 칸", () => {
    const NOV = Date.UTC(2026, 10, 1, 4) / 1000, DEC = Date.UTC(2026, 11, 1, 5) / 1000;
    const LIVE = Date.UTC(2026, 11, 9, 21, 0, 1) / 1000;
    const s = series(24 * 40, () => 5, () => 2, Date.UTC(2026, 10, 1) / 1000); // 11-01 ~ 12-10
    const pts = valued(alignMentions(s, [NOV, DEC, LIVE], "month"));
    expect(pts.map(p => p.time)).toEqual([NOV]);
  });

  it("출력 시각은 봉 시각, 오름차순", () => {
    const s = series(24 * 5, () => 3);
    expect(alignMentions(s, [TUE, FRI, MON], "day").map(p => p.time)).toEqual([FRI, MON, TUE]);
  });
});

describe("overlayReadable", () => {
  it("5분봉은 한 봉이라도 있으면 그린다", () => {
    expect(overlayReadable("min", 1)).toBe(true);
    expect(overlayReadable("min", 0)).toBe(false);
  });
  it("일·주·월·년은 언급 봉이 10개 이상일 때만 — 몇 점이면 잡음처럼 읽힌다", () => {
    expect(overlayReadable("day", 9)).toBe(false);
    expect(overlayReadable("day", 10)).toBe(true);
    expect(overlayReadable("week", 4)).toBe(false);
  });
  it("월봉은 5봉부터 — 보관소 추정 6개월이면 월봉에도 그린다 (#199)", () => {
    expect(overlayReadable("month", 4)).toBe(false);
    expect(overlayReadable("month", 5)).toBe(true);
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

describe("toLineData — 계단선 (#215)", () => {
  // 계단선의 선분 (i−1 → i) 은 y(i−1) 가로선(점 i−1 색) + x(i) 세로선(점 i 색)이다.
  // 공백 앞 점만 투명하게 하면 공백 끝에 y(i−1)→y(i) 세로선이 남는다 — 공백 앞 점 값을 다음 값에 맞춰 없앤다.
  const T = (n: number) => T0 + n * 300;
  it("공백 앞 투명 점은 다음 값과 같아 공백 끝 세로선이 생기지 않는다", () => {
    const pts = [{ time: T(0), m: 5, b: 2, k: 10 }, { time: T(1), m: 6, b: 2, k: 10 }, { time: T(2) }, { time: T(3), m: 9, b: 2, k: 10 }];
    expect(toLineData(pts, p => p.m, { steps: true })).toEqual([
      { time: T(0), value: 5 },
      { time: T(1), value: 9, color: "transparent" },
      { time: T(3), value: 9 },
    ]);
  });
  it("공백이 끝에 있으면 값을 그대로 둔다", () => {
    const pts = [{ time: T(0), m: 5, b: 2, k: 10 }, { time: T(1), m: 6, b: 2, k: 10 }, { time: T(2) }];
    expect(toLineData(pts, p => p.m, { steps: true })).toEqual([{ time: T(0), value: 5 }, { time: T(1), value: 6 }]);
  });
});

describe("alignEstimate — 보관소 추정 (#199)", () => {
  const OPEN = 14 * H + 30 * 60;
  // 11-30(월) ~ 12-03(목) 장 마감, 이력 시작 12-04
  const closes = [0, 1, 2, 3].map(k => Date.UTC(2026, 10, 30 + k, 21) / 1000);
  const est = { t: closes, m: [10, 20, 30, 40] };
  const bars = [0, 1, 2, 3, 4].map(k => Date.UTC(2026, 10, 30 + k) / 1000 + OPEN); // 월~금 일봉

  it("일봉: 이력 시작 전 봉에만 마감 값, 평소·×3 기준은 없다", () => {
    const pts = alignEstimate(est, bars, "day");
    expect(pts).toEqual(bars.slice(0, 4).map((time, i) => ({ time, m: est.m[i], b: null, k: null })));
  });

  it("추정이 없으면 빈 배열", () => {
    expect(alignEstimate(null, bars, "day")).toEqual([]);
  });
});
