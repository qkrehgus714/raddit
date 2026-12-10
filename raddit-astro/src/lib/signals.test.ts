import { describe, expect, it } from "vitest";
import fixture from "./fixtures/signals-2026-12-03.json";
import {
  SIGNAL, accel1h, classifyStage, computeBaseline, holdLevel, isPriceSpike, judgeSurge,
  p1FromQuote, p5FromDaily, pickBaseline, pickUnrelated, priceOf, refreshScreenerForSession, tickerFlags,
} from "./signals";

const H = 3600;
const NOW = 1_796_300_000 - (1_796_300_000 % H); // 정시

describe("judgeSurge — 등급 경계 (D1·D2)", () => {
  it("M=10, B=0 → 급증 (ratio 6, delta 10)", () => {
    expect(judgeSurge(10, 0)?.level).toBe("surge");
  });
  it("M=9 는 급증 하한 미달 → 관찰", () => {
    expect(judgeSurge(9, 0)?.level).toBe("watch");
  });
  it("평활: B=0, M=3 은 아무 등급도 아니다 (하한 미달)", () => {
    expect(judgeSurge(3, 0)).toBeNull();
  });
  it("강: M≥20, delta≥10, ratio≥5", () => {
    expect(judgeSurge(20, 2)?.level).toBe("strong");   // (22)/(4)=5.5
    expect(judgeSurge(20, 3)?.level).toBe("surge");    // 22/5=4.4
  });
  it("delta 미달이면 등급 없음 (M=10, B=2.5 → delta 7.5)", () => {
    expect(judgeSurge(10, 2.5)).toBeNull();
  });
  it("ratio 3 정확히는 통과, 그 아래는 탈락", () => {
    expect(judgeSurge(13, 3)?.level).toBe("surge");    // 15/5 = 3
    expect(judgeSurge(12, 3)).toBeNull();               // 14/5 = 2.8
  });
  it("관찰: M≥5, delta≥4, ratio≥3", () => {
    expect(judgeSurge(5, 0)?.level).toBe("watch");      // 7/2=3.5
    expect(judgeSurge(5, 1)).toBeNull();                // 7/3=2.33
    expect(judgeSurge(4, 0)).toBeNull();
  });
  it("ratio·delta 를 함께 돌려준다", () => {
    const r = judgeSurge(21, 1)!;
    expect(r.ratio).toBeCloseTo(23 / 3, 6);
    expect(r.delta).toBe(20);
  });
  it("단어 티커는 강 등급 금지 → 급증으로 내린다 (D6)", () => {
    expect(judgeSurge(40, 1, { wordTicker: true })?.level).toBe("surge");
  });
});

describe("holdLevel — 이탈 히스테리시스", () => {
  it("새 판정이 있으면 그대로", () => {
    expect(holdLevel("watch", judgeSurge(12, 0), 12, 0)).toBe("surge");
  });
  it("판정이 꺼져도 ratio ≥ 2 이고 M ≥ 하한×0.7 이면 유지", () => {
    // 이전 급증(하한 10), 지금 M=8 B=2 → ratio 2.5, 등급 없음 → 7 이상이라 유지
    expect(holdLevel("surge", judgeSurge(8, 2), 8, 2)).toBe("surge");
  });
  it("ratio 가 2 아래로 떨어지면 끈다", () => {
    expect(holdLevel("surge", judgeSurge(10, 5), 10, 5)).toBeNull(); // 12/7=1.7
  });
  it("M 이 하한의 70% 아래면 끈다", () => {
    expect(holdLevel("surge", judgeSurge(6, 0), 6, 0)).toBe("watch"); // 새 판정 watch 가 우선
    expect(holdLevel("surge", null, 6, 0)).toBeNull();                 // 6 < 7
  });
  it("이전 상태가 없으면 새 판정만", () => {
    expect(holdLevel(null, null, 8, 2)).toBeNull();
  });
});

describe("computeBaseline — 7일 기준선", () => {
  const row = (hAgo: number, ticker: string, mentions: number) => ({ ts: NOW - hAgo * H, ticker, mentions });

  it("[t−7d, t−24h) 시간 스냅샷 평균, 목록에 없던 시각은 0", () => {
    const rows = [];
    for (let h = 25; h < 25 + 48; h++) rows.push(row(h, "AAA", 1)); // 48개 스냅샷 (24h 정각은 경계 밖)
    rows.push(row(30, "BBB", 48)); // BBB 는 한 시각에만 → 평균 1
    const b = computeBaseline(rows, NOW);
    expect(b.snapCount).toBe(48);
    expect(b.byTicker.get("AAA")).toBeCloseTo(1, 6);
    expect(b.byTicker.get("BBB")).toBeCloseTo(1, 6);
  });

  it("t−24h 정각 스냅샷은 넣지 않는다 (현재 24h 창과 겹치지 않게)", () => {
    const b = computeBaseline([row(24, "A", 10), row(23, "A", 99), row(25, "A", 2)], NOW);
    // 24h 정각은 경계 미포함 → 25h 만 들어간다
    expect(b.snapCount).toBe(1);
    expect(b.byTicker.get("A")).toBe(2);
  });

  it("days = 실제로 쌓인 기준선 일수 (시간 스냅샷 수 / 24, 소수 1자리)", () => {
    const rows = [];
    for (let h = 25; h < 25 + 52; h++) rows.push(row(h, "AAA", 1)); // 52개 = 약 2.2일
    expect(computeBaseline(rows, NOW).days).toBe(2.2);
    expect(computeBaseline([], NOW).days).toBe(0);
  });

  it("7일 전 정각은 넣고 그보다 이전은 뺀다", () => {
    const b = computeBaseline([row(168, "A", 4), row(169, "A", 100)], NOW);
    expect(b.snapCount).toBe(1);
    expect(b.byTicker.get("A")).toBe(4);
  });
});

describe("pickBaseline — 정상(7d)·임시(24h) 모드 전환", () => {
  const base = (snapCount: number) => ({ snapCount, byTicker: new Map([["A", 3.6]]) });
  it("스냅샷 48개 이상이면 7d", () => {
    expect(pickBaseline(base(SIGNAL.MIN_BASELINE_SNAPS), "A", 1)).toEqual({ value: 3.6, src: "7d" });
  });
  it("47개면 임시 기준선 mentions_24h_ago", () => {
    expect(pickBaseline(base(SIGNAL.MIN_BASELINE_SNAPS - 1), "A", 1)).toEqual({ value: 1, src: "24h" });
  });
  it("7d 모드에서 목록에 없던 종목은 0", () => {
    expect(pickBaseline(base(48), "ZZZ", 5)).toEqual({ value: 0, src: "7d" });
  });
  it("임시 모드에서 mentions_24h_ago 가 null 이면 0", () => {
    expect(pickBaseline(null, "A", null)).toEqual({ value: 0, src: "24h" });
  });
});

describe("classifyStage — 4단계 (D4·D5·D7)", () => {
  it("−5 < p1 < 5 이고 p5 < 20 → 조기", () => {
    expect(classifyStage("surge", 4.9, 19.9)).toBe("early");
    expect(classifyStage("surge", -4.9, 0)).toBe("early");
  });
  it("p1 ≥ 5 또는 p5 ≥ 20 → 진행", () => {
    expect(classifyStage("surge", 5, 0)).toBe("active");
    expect(classifyStage("surge", 0, 20)).toBe("active");
  });
  it("p1 ≤ −5 → 언급↑·가격↓ (p5 와 무관)", () => {
    expect(classifyStage("strong", -5, 50)).toBe("down");
  });
  it("등급이 없으면 단계도 없다", () => {
    expect(classifyStage(null, 10, 10)).toBeNull();
  });
  it("ETF 는 조기에서 뺀다, 진행·하락은 남긴다 (D7)", () => {
    expect(classifyStage("surge", 0, 0, { etf: true })).toBeNull();
    expect(classifyStage("surge", 6, 0, { etf: true })).toBe("active");
    expect(classifyStage("surge", -6, 0, { etf: true })).toBe("down");
  });
  it("가격을 모르면 조기로 본다 (p1·p5 null)", () => {
    expect(classifyStage("surge", null, null)).toBe("early");
  });
});

describe("isPriceSpike — 레딧 무관 판정용 가격 급등 (D9)", () => {
  it("p1 ≥ 10 또는 p5 ≥ 25", () => {
    expect(isPriceSpike(10, 0, 1e6)).toBe(true);
    expect(isPriceSpike(0, 25, 1e6)).toBe(true);
    expect(isPriceSpike(9.9, 24.9, 1e6)).toBe(false);
  });
  it("평균 거래량 50k 미만이면 제외 (소형주 노이즈 컷)", () => {
    expect(isPriceSpike(50, 50, 49_999)).toBe(false);
    expect(isPriceSpike(50, 50, null)).toBe(false);
  });
});

describe("p1FromQuote — 기준 가격 출처 고정", () => {
  it("정규장은 regularMarketChangePercent", () => {
    expect(p1FromQuote({ price: 10, ext_price: null, day_change_pct: 3.2, market_state: "REGULAR" })).toBe(3.2);
  });
  it("프리마켓은 장외가 / 직전 정규장 종가 − 1", () => {
    expect(p1FromQuote({ price: 10, ext_price: 11, day_change_pct: 1, market_state: "PRE" })).toBeCloseTo(10, 6);
  });
  it("애프터는 전일 종가 대비 누적 (정규장 등락 + 장외 등락) — 오늘 오른 종목이 저녁에 '조기'로 바뀌지 않게", () => {
    // 정규장 +10% 로 10 에 마감, 애프터 9.9 → 전일 종가(10/1.1) 대비 +8.9%
    expect(p1FromQuote({ price: 10, ext_price: 9.9, day_change_pct: 10, market_state: "POST" })).toBeCloseTo(8.9, 6);
    expect(p1FromQuote({ price: 10, ext_price: 10, day_change_pct: 7.4, market_state: "CLOSED" })).toBeCloseTo(7.4, 6);
  });
  // 야간(OVERNIGHT): 같은 ET 날짜 저녁(21~24시)은 애프터와 같이 누적, 자정을 넘으면
  // 다음 거래일의 프리와 같이 "직전 정규장 종가 대비". 일요일 밤은 금요일 종가 대비.
  const FRI_CLOSE = Date.parse("2026-12-04T21:00:00Z") / 1000;   // 금 16:00 ET
  const MON_CLOSE = Date.parse("2026-12-07T21:00:00Z") / 1000;   // 월 16:00 ET
  it("일요일 밤 야간은 금요일 종가 대비 — 금요일 등락을 다시 세지 않는다", () => {
    const now = Date.parse("2026-12-07T05:30:00Z") / 1000;       // 월 00:30 ET
    expect(p1FromQuote({ price: 30.99, ext_price: 32.24, day_change_pct: -10.5,
      market_state: "OVERNIGHT", regular_time: FRI_CLOSE }, now)).toBeCloseTo((32.24 / 30.99 - 1) * 100, 6);
    const sunNight = Date.parse("2026-12-07T02:30:00Z") / 1000;  // 일 21:30 ET
    expect(p1FromQuote({ price: 30.99, ext_price: 32.24, day_change_pct: -10.5,
      market_state: "OVERNIGHT", regular_time: FRI_CLOSE }, sunNight)).toBeCloseTo((32.24 / 30.99 - 1) * 100, 6);
  });
  it("평일 저녁 야간(같은 ET 날짜)은 애프터처럼 누적 — 오늘 오른 종목이 '조기'로 돌아가지 않게", () => {
    const now = Date.parse("2026-12-08T02:30:00Z") / 1000;       // 월 21:30 ET
    expect(p1FromQuote({ price: 10, ext_price: 9.9, day_change_pct: 10,
      market_state: "OVERNIGHT", regular_time: MON_CLOSE }, now)).toBeCloseTo(8.9, 6);
  });
  it("자정 넘은 야간은 직전 종가 대비", () => {
    const now = Date.parse("2026-12-08T06:00:00Z") / 1000;       // 화 01:00 ET
    expect(p1FromQuote({ price: 10, ext_price: 9.9, day_change_pct: 10,
      market_state: "OVERNIGHT", regular_time: MON_CLOSE }, now)).toBeCloseTo(-1, 6);
  });
  it("장외인데 장외가가 없으면 정규장 변화율", () => {
    expect(p1FromQuote({ price: 10, ext_price: null, day_change_pct: 2, market_state: "PRE" })).toBe(2);
  });
});

describe("p5FromDaily — 5거래일 변화율", () => {
  const day = (iso: string, c: number) => ({ t: Date.parse(iso + "T14:30:00Z") / 1000, c });
  const pts = [
    day("2026-11-24", 10), day("2026-11-25", 11), day("2026-11-26", 12),
    day("2026-11-28", 13), day("2026-12-01", 14), day("2026-12-02", 15), day("2026-12-03", 99),
  ];
  it("오늘(ET) 봉은 빼고 직전 종가 / 그 5거래일 전 종가 − 1", () => {
    // 오늘 = 12-03 → 마지막 완료 종가 12-02(15), 5거래일 전 11-24(10)
    expect(p5FromDaily(pts, "2026-12-03")).toBeCloseTo(50, 6);
  });
  it("오늘 봉이 아직 없으면 마지막 봉부터", () => {
    expect(p5FromDaily(pts.slice(0, 6), "2026-12-03")).toBeCloseTo(50, 6);
  });
  it("봉이 6개 미만이면 null", () => {
    expect(p5FromDaily(pts.slice(0, 5), "2026-12-03")).toBeNull();
  });
});

describe("accel1h — 1시간 가속 근사", () => {
  it("M − M_1h + M_1h/24", () => {
    expect(accel1h(30, 24)).toBeCloseTo(7, 6);
  });
  it("한 시간 전 값이 없으면 null", () => {
    expect(accel1h(30, null)).toBeNull();
  });
});

describe("tickerFlags", () => {
  it("단어 티커·ETF·가속 꼬리표", () => {
    expect(tickerFlags("TIL", { quoteType: "EQUITY", mentions: 8, accel: null })).toEqual(["word_ticker"]);
    expect(tickerFlags("UPRO", { quoteType: "ETF", mentions: 10, accel: null })).toEqual(["etf"]);
    expect(tickerFlags("XYZ", { quoteType: null, mentions: 30, accel: 6 })).toEqual(["accelerating"]);
    expect(tickerFlags("XYZ", { quoteType: null, mentions: 60, accel: 6 })).toEqual([]); // max(5, 60/6=10)
  });
});

describe("§9 픽스처 (2026-12-03, 임시 기준선) — 회귀 기준", () => {
  for (const r of fixture.rows) {
    it(`${r.ticker} → ${r.expect.level ?? "-"} / ${r.expect.stage ?? "-"}`, () => {
      const b = pickBaseline(null, r.ticker, r.mentions_24h_ago);
      const word = SIGNAL.WORD_TICKERS.has(r.ticker);
      const surge = judgeSurge(r.mentions, b.value, { wordTicker: word });
      expect(surge?.level ?? null).toBe(r.expect.level);
      const stage = surge
        ? classifyStage(surge.level, r.p1, r.p5, { etf: !!(r as { etf?: boolean }).etf })
        : isPriceSpike(r.p1, r.p5, 1e6) ? "unrelated" : null;
      expect(stage).toBe(r.expect.stage);
      if ((r.expect as { flag?: string }).flag) {
        expect(tickerFlags(r.ticker, { quoteType: null, mentions: r.mentions, accel: null }))
          .toContain((r.expect as { flag?: string }).flag);
      }
    });
  }
});

describe("pickUnrelated — 레딧 밖 급등 (D9·§5.3)", () => {
  const q = (p1: number, over: Record<string, unknown> = {}) => ({
    price: 10, ext_price: null, day_change_pct: p1, market_state: "REGULAR", avg_vol_10d: 1e6,
    name: "Co", quote_type: "EQUITY", ...over,
  });
  const row = (ticker: string, p1: number, p5: number | null, source: "watch" | "screener" = "screener", over = {}) =>
    ({ ticker, quote: q(p1, over) as never, p5, source });

  it("가격 급등이고 언급 급증 등급이 없으면 레딧 무관", () => {
    const out = pickUnrelated([row("ARQQ", 42.9, 88), row("QUBT", 4.9, 27), row("FLAT", 2, 3)], {
      mentions: new Map([["ARQQ", 1], ["QUBT", 1]]), baseline: () => ({ value: 1, src: "24h" }), signalTickers: new Set(),
    });
    expect(out.map(u => u.ticker)).toEqual(["ARQQ", "QUBT"]); // p1 내림차순
    expect(out[0]).toMatchObject({ mentions: 1, source: "screener", p1: 42.9, p5: 88 });
  });

  it("신호 목록에 있거나 급증 등급(관찰 포함)이 있으면 뺀다", () => {
    const out = pickUnrelated([row("CRWD", 14, 13), row("IONQ", 20, 28)], {
      mentions: new Map([["IONQ", 26]]), baseline: () => ({ value: 0, src: "24h" }), signalTickers: new Set(["CRWD"]),
    });
    expect(out).toEqual([]);
  });

  it("평균 거래량 50k 미만은 뺀다", () => {
    const out = pickUnrelated([row("PENNY", 80, 100, "watch", { avg_vol_10d: 10_000 })], {
      mentions: new Map(), baseline: () => ({ value: 0, src: "24h" }), signalTickers: new Set(),
    });
    expect(out).toEqual([]);
  });

  // 야간에 체결이 없는 종목(실측 12-07 SOXS)은 p1 이 금요일 등락 그대로라 '야간' 표시를 달면 거짓이다.
  it("야간 체결가로 p1 을 냈을 때만 p1_overnight", () => {
    const now = Date.parse("2026-12-07T05:30:00Z") / 1000;
    const out = pickUnrelated([
      row("MOVE", 0, 30, "watch", { market_state: "OVERNIGHT", ext_price: 12, regular_time: null }),
      row("STALE", 19.5, 30, "watch", { market_state: "OVERNIGHT", ext_price: null }),
    ], { mentions: new Map(), baseline: () => ({ value: 0, src: "24h" }), signalTickers: new Set(), nowSec: now });
    expect(out.map(u => [u.ticker, u.p1_overnight])).toEqual([["MOVE", true], ["STALE", false]]);
  });

  it("같은 티커가 두 출처에 있으면 스크리너를 남긴다", () => {
    const out = pickUnrelated([row("VGAS", -12, 212, "watch"), row("VGAS", -12, 212, "screener")], {
      mentions: new Map(), baseline: () => ({ value: 0, src: "24h" }), signalTickers: new Set(),
    });
    expect(out.map(u => [u.ticker, u.source])).toEqual([["VGAS", "screener"]]);
  });
});

describe("refreshScreenerForSession — 야간엔 스크리너 종목 시세를 다시 받는다 (N4)", () => {
  // 스크리너(day_gainers 등)는 overnightPrice 를 받지 않아 야간에 PREPRE + 전 거래일 등락을 준다
  const sq = (state: string, pct: number, ext: number | null = null) => ({
    price: 10, ext_price: ext, day_change_pct: pct, market_state: state, avg_vol_10d: 1e6,
    name: "Co", quote_type: "EQUITY", regular_time: null,
  }) as never;

  it("야간이면 screener 출처만 v7 시세로 바꾸고 출처는 유지한다", async () => {
    const pool = new Map<string, { q: never; source: "watch" | "screener" }>([
      ["FRI", { q: sq("PREPRE", 40), source: "screener" }],
      ["W", { q: sq("OVERNIGHT", 1, 10.5), source: "watch" }],
    ]);
    const asked: string[][] = [];
    await refreshScreenerForSession(pool, "overnight", async (ts) => {
      asked.push(ts);
      return new Map([["FRI", sq("OVERNIGHT", 40, 10.1)]]);
    });
    expect(asked).toEqual([["FRI"]]);
    expect((pool.get("FRI")!.q as any).market_state).toBe("OVERNIGHT");
    expect(pool.get("FRI")!.source).toBe("screener");
    // 금요일 +40% 가 아니라 야간 체결가 기준(+1%)으로 판정된다
    const now = Date.parse("2026-12-07T05:30:00Z") / 1000;
    const out = pickUnrelated([...pool].map(([ticker, { q, source }]) => ({ ticker, quote: q, source, p5: null })),
      { mentions: new Map(), baseline: () => ({ value: 0, src: "24h" }), signalTickers: new Set(), nowSec: now });
    expect(out.map(u => u.ticker)).toEqual([]);
  });

  it("야간에 다시 받지 못한 스크리너 종목은 뺀다 (지난 거래일 값을 보여 주지 않게)", async () => {
    const pool = new Map([["FRI", { q: sq("PREPRE", 40), source: "screener" as const }]]);
    await refreshScreenerForSession(pool, "overnight", async () => new Map());
    expect(pool.size).toBe(0);
  });

  it("야간이 아니면 아무것도 하지 않는다", async () => {
    const pool = new Map([["A", { q: sq("REGULAR", 12), source: "screener" as const }]]);
    let called = false;
    await refreshScreenerForSession(pool, "regular", async () => { called = true; return new Map(); });
    expect(called).toBe(false);
    expect(pool.size).toBe(1);
  });
});

describe("priceOf — 표시 가격과 그 세션 (#174)", () => {
  it("야간 체결가가 있으면 야간가를 보이고 정규장 가격을 따로 낸다", () => {
    expect(priceOf({ price: 96.12, ext_price: 89.1, market_state: "OVERNIGHT" }))
      .toEqual({ price: 89.1, price_session: "overnight", regular_price: 96.12 });
  });
  it("프리·애프터도 세션을 밝힌다", () => {
    expect(priceOf({ price: 10, ext_price: 11, market_state: "PRE" }).price_session).toBe("pre");
    expect(priceOf({ price: 10, ext_price: 11, market_state: "POSTPOST" }).price_session).toBe("post");
  });
  it("정규장이거나 장외 체결이 없으면 정규장 가격", () => {
    expect(priceOf({ price: 10, ext_price: 11, market_state: "REGULAR" })).toEqual({ price: 10, price_session: "regular", regular_price: 10 });
    expect(priceOf({ price: 10, ext_price: null, market_state: "OVERNIGHT" })).toEqual({ price: 10, price_session: "regular", regular_price: 10 });
  });
});
