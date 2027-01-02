import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { closeDb, getDb, openReadOnly } from "./db";
import { saveMentionSnap } from "./history";
import {
  _resetSignalState, _setSignalDeps, computeBaseline, computeSignals, getMentionLive, getSignals, loadBaseline, refreshLive, recentEvents, saveEvent,
  setUnrelatedSource, SIGNAL, type SignalDeps,
} from "./signals";
import type { MentionItem, SpikeQuote } from "./upstream";

const H = 3600;
const NOW = Date.UTC(2026, 11, 3, 15, 0, 0) / 1000; // 2026-12-03 15:00 UTC (ET 10:00, 정규장)

beforeEach(() => {
  process.env.RADDIT_DB_PATH = ":memory:";
  closeDb();
  _resetSignalState();
  setUnrelatedSource(null);
});
afterEach(() => {
  closeDb();
  delete process.env.RADDIT_DB_PATH;
  delete process.env.RADDIT_HISTORY_DB_PATH;
});

const mention = (ticker: string, mentions: number, m24: number | null = 1): MentionItem =>
  ({ rank: 0, ticker, mentions, upvotes: 0, mentions_24h_ago: m24 ?? undefined, rank_24h_ago: 100 });

const quote = (o: Partial<SpikeQuote> = {}): SpikeQuote => ({
  price: 10, ext_price: null, volume: 1e6, avg_vol_10d: 1e6, market_state: "REGULAR", name: "Co", regular_time: null,
  day_change_pct: 0, bid: null, ask: null, bid_size: null, ask_size: null, quote_type: "EQUITY", ...o,
});

function deps(over: Partial<SignalDeps> & { mentions: MentionItem[]; quotes?: Record<string, Partial<SpikeQuote>> }): SignalDeps {
  return {
    fetchMentions: async () => over.mentions,
    fetchQuotes: async (tickers) => new Map(tickers.map(t => [t, quote(over.quotes?.[t])])),
    fetchDaily: async () => [],
    checkNews: async () => ({ news: "none", news_title: null, news_url: null }),
    db: () => getDb(),
    baseline: () => null,
    ...over,
  };
}

describe("signal_event 스키마", () => {
  it("같은 종목·단계·UTC 날짜는 한 번만 들어간다 (생성 컬럼 UNIQUE)", () => {
    const db = getDb()!;
    const e = {
      ticker: "CRWD", kind: "surge" as const, stage: "active" as const, level: "strong" as const,
      detected_at: NOW, mentions: 21, baseline: 1, baseline_src: "24h" as const, ratio: 7.7,
      price: 239, p1: 7.4, p5: 13.5, market_state: "REGULAR", news: null, news_title: null, news_url: null,
    };
    expect(saveEvent(db, e)).toBe(true);
    expect(saveEvent(db, { ...e, detected_at: NOW + 3 * H })).toBe(false);          // 같은 날
    expect(saveEvent(db, { ...e, stage: "early", detected_at: NOW + H })).toBe(true); // 다른 단계
    expect(saveEvent(db, { ...e, detected_at: NOW + 24 * H })).toBe(true);          // 다음 날
    expect(recentEvents(db, NOW + 24 * H).map(x => x.stage)).toEqual(["active", "early", "active"]);
  });
});

describe("loadBaseline — SQL 이 순수 함수와 같은 값을 낸다", () => {
  it("합성 7일치 mention_snap", () => {
    const db = getDb()!;
    const rows: Array<{ ts: number; ticker: string; mentions: number }> = [];
    for (let h = 0; h < 7 * 24 + 3; h++) {
      const ts = NOW - h * H;
      const items: MentionItem[] = [mention("AAA", 1 + (h % 5))];
      if (h % 3 === 0) items.push(mention("BBB", 4));
      saveMentionSnap(db, ts, items.map((it, i) => ({ ...it, rank: i + 1 })));
      for (const it of items) rows.push({ ts, ticker: it.ticker, mentions: it.mentions });
    }
    const sql = loadBaseline(db, NOW);
    const pure = computeBaseline(rows, NOW);
    expect(sql.snapCount).toBe(pure.snapCount);
    expect(sql.snapCount).toBe(6 * 24); // (t−24h, t−168h] 정각들 = 25..168h 전 = 144개
    expect(sql.days).toBe(pure.days);
    expect(sql.days).toBe(6); // 창이 꽉 차도 "7일"이 아니라 24시간 전까지 6일치
    for (const t of ["AAA", "BBB"]) expect(sql.byTicker.get(t)).toBeCloseTo(pure.byTicker.get(t)!, 9);
  });

  it("기준선 질의는 인덱스를 탄다 (EXPLAIN QUERY PLAN)", () => {
    const db = getDb()!;
    const plan = db.prepare(
      "EXPLAIN QUERY PLAN SELECT ticker, SUM(mentions) FROM mention_snap WHERE ts >= ? AND ts < ? GROUP BY ticker",
    ).all(0, 1) as unknown as Array<{ detail: string }>;
    expect(plan.map(p => p.detail).join(" | ")).toMatch(/USING (COVERING )?INDEX|USING PRIMARY KEY|SEARCH/);
  });
});

describe("openReadOnly — dev 가 prod 이력을 읽기 전용으로 (D11)", () => {
  it("다른 파일의 mention_snap 을 읽고, 쓰기는 거절된다", () => {
    const dir = mkdtempSync(join(tmpdir(), "raddit-sig-"));
    const path = join(dir, "prod.db");
    process.env.RADDIT_DB_PATH = path;
    closeDb();
    saveMentionSnap(getDb()!, NOW - 30 * H, [{ ...mention("AAA", 9), rank: 1 }]);
    closeDb();
    const ro = openReadOnly(path)!;
    expect(loadBaseline(ro, NOW).byTicker.get("AAA")).toBe(9);
    expect(() => ro.exec("DELETE FROM mention_snap")).toThrow();
  });

  it("열 수 없는 경로는 null (던지지 않는다)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(openReadOnly(join(tmpdir(), "nope-raddit", "x.db"))).toBeNull();
    warn.mockRestore();
  });
});

describe("computeSignals — 1회 계산", () => {
  it("오집계로 확인된 짧은 티커(AG·PB·SF·GLP·ATS)는 신호에서 뺀다 (S4)", async () => {
    const p = await computeSignals(deps({
      mentions: [mention("AG", 34, 1), mention("PB", 15, 1), mention("SF", 10, 1), mention("GLP", 17, 2),
        mention("ATS", 9, null), mention("CRWD", 21, 1)],
      quotes: { CRWD: { day_change_pct: 7.4 } },
    }), NOW * 1000);
    expect(p.items.map(i => i.ticker)).toEqual(["CRWD"]);
    expect(p.events.map(e => e.ticker)).toEqual(["CRWD"]);
  });

  it("급증 종목만 단계와 함께 나오고 이벤트가 저장된다", async () => {
    const p = await computeSignals(deps({
      mentions: [mention("CRWD", 21, 1), mention("NVDA", 558, 404), mention("IONQ", 7, null)],
      quotes: { CRWD: { day_change_pct: 7.4 }, IONQ: { day_change_pct: 7 } },
    }), NOW * 1000);
    expect(p.items.map(i => [i.ticker, i.level, i.stage])).toEqual([
      ["CRWD", "strong", "active"], ["IONQ", "watch", "active"],
    ]);
    expect(p.baseline.mode).toBe("24h");
    expect(p.persisted).toBe(true);
    // 관찰 등급은 이벤트를 남기지 않는다
    expect(p.events.map(e => e.ticker)).toEqual(["CRWD"]);
    expect(p.items[0].first_seen).toBe(NOW);
    expect(p.items[0].news).toBe("none");
  });

  it("단계가 바뀌면 전이 이벤트를 한 번 더 남긴다", async () => {
    const m = [mention("SNOW", 60, 5)];
    await computeSignals(deps({ mentions: m, quotes: { SNOW: { day_change_pct: 2 } } }), NOW * 1000);
    await computeSignals(deps({ mentions: m, quotes: { SNOW: { day_change_pct: 2.5 } } }), (NOW + 90) * 1000);
    const p = await computeSignals(deps({ mentions: m, quotes: { SNOW: { day_change_pct: 6 } } }), (NOW + 180) * 1000);
    expect(p.events.map(e => [e.kind, e.stage])).toEqual([["stage_change", "active"], ["surge", "early"]]);
    expect(p.items[0].prev_stage).toBe("early");
    expect(p.items[0].stage_since).toBe(NOW + 180);
    expect(p.items[0].first_seen).toBe(NOW);
  });

  it("ETF 의 조기는 빠진다 (D7)", async () => {
    const p = await computeSignals(deps({
      mentions: [mention("UPRO", 10, 1)], quotes: { UPRO: { quote_type: "ETF", day_change_pct: -2.1 } },
    }), NOW * 1000);
    expect(p.items).toEqual([]);
  });

  it("DB 가 없어도 임시 모드로 동작한다 (앱이 죽지 않는다)", async () => {
    const p = await computeSignals(deps({
      mentions: [mention("CRM", 84, 2)], quotes: { CRM: { day_change_pct: -9 } }, db: () => null,
    }), NOW * 1000);
    expect(p.items[0].stage).toBe("down");
    expect(p.persisted).toBe(false);
    expect(p.events).toEqual([]);
  });

  it("7일 기준선이 차 있으면 7d 모드로 판정한다", async () => {
    const table = { snapCount: SIGNAL.MIN_BASELINE_SNAPS, byTicker: new Map([["LAES", 0.2]]) };
    const p = await computeSignals(deps({
      mentions: [mention("LAES", 76, 19)], quotes: { LAES: { day_change_pct: 35 } }, baseline: () => table,
    }), NOW * 1000);
    expect(p.items[0]).toMatchObject({ baseline: 0.2, baseline_src: "7d", level: "strong" });
    expect(p.baseline.mode).toBe("7d");
    expect(p.baseline.coverage_7d).toBe(1);
    expect(p.baseline.days).toBe(2); // 48 스냅샷 = 2일치 — 화면 라벨에 그대로 쓴다
  });

  it("히스테리시스: 하한 바로 아래로 내려가도 바로 꺼지지 않는다", async () => {
    await computeSignals(deps({ mentions: [mention("ECC", 15, 1)] }), NOW * 1000);
    const p = await computeSignals(deps({ mentions: [mention("ECC", 8, 2)] }), (NOW + 90) * 1000);
    expect(p.items.map(i => [i.ticker, i.level])).toEqual([["ECC", "surge"]]);
    const off = await computeSignals(deps({ mentions: [mention("ECC", 6, 2)] }), (NOW + 180) * 1000);
    expect(off.items).toEqual([]);
  });

  it("같은 티커 중복은 먼저 나온 쪽만 쓴다", async () => {
    const p = await computeSignals(deps({ mentions: [mention("BB", 19, 1), mention("BB", 3, 1)] }), NOW * 1000);
    expect(p.items.length).toBe(1);
    expect(p.items[0].mentions).toBe(19);
  });

  it("레딧 밖 급등 공급원이 있으면 신호 종목은 빼고 받는다", async () => {
    setUnrelatedSource(async (ctx) => [
      { ticker: "ARQQ", name: null, price: 1, price_session: "regular", regular_price: 1, p1: 42.9, p5: 88, mentions: ctx.mentions.get("ARQQ")?.mentions ?? 0,
        market_state: "REGULAR", p1_overnight: false, source: "screener" },
    ]);
    const p = await computeSignals(deps({ mentions: [mention("ARQQ", 1, 1)] }), NOW * 1000);
    expect(p.unrelated.map(u => [u.ticker, u.mentions])).toEqual([["ARQQ", 1]]);
    // 레딧 무관도 이력에 남긴다 (kind price_only, 하루 한 번)
    expect(p.events.map(e => [e.ticker, e.kind, e.stage])).toEqual([["ARQQ", "price_only", "unrelated"]]);
    const again = await computeSignals(deps({ mentions: [mention("ARQQ", 1, 1)] }), (NOW + 90) * 1000);
    expect(again.events.length).toBe(1);
  });
});

describe("computeSignals — 시장 보정 평소 (B2)", () => {
  /** 평소 10인 종목 n개가 모두 m 회 — 시장 전체가 같이 움직인 경우 */
  const crowd = (n: number, m: number) => Array.from({ length: n }, (_, k) => mention(`C${k}`, m, 10));
  const table = (tickers: string[], b = 10) => ({ snapCount: SIGNAL.MIN_BASELINE_SNAPS, byTicker: new Map(tickers.map(t => [t, b])) });

  it("시장 전체가 3배면 같이 3배 오른 종목은 신호가 아니다", async () => {
    const ms = crowd(20, 34);
    const p = await computeSignals(deps({ mentions: ms, baseline: () => table(ms.map(m => m.ticker)) }), NOW * 1000);
    expect(p.items).toEqual([]);
    expect(p.baseline.market_factor).toBeCloseTo(3);
  });

  it("시장이 3배일 때 혼자 15배 뛴 종목은 신호, 평소는 시장 보정값으로 싣는다", async () => {
    const ms = [...crowd(20, 34), mention("ZZZ", 178, 10)];
    const p = await computeSignals(deps({
      mentions: ms, baseline: () => table(ms.map(m => m.ticker)), quotes: { ZZZ: { day_change_pct: 1 } },
    }), NOW * 1000);
    expect(p.items.map(i => i.ticker)).toEqual(["ZZZ"]);
    expect(p.items[0].baseline).toBeCloseTo(30);
  });

  it("지도 실시간 점의 평소도 같은 보정값", async () => {
    const ms = crowd(20, 34);
    await computeSignals(deps({ mentions: ms, baseline: () => table(ms.map(m => m.ticker)) }), NOW * 1000);
    expect(getMentionLive(["C0"]).m.C0?.[1]).toBeCloseTo(30);
  });
});

describe("getSignals — 최신 결과 직렬화", () => {
  it("폴러가 없어도 결과가 2분 넘게 묵으면 다시 계산한다", async () => {
    let calls = 0;
    _setSignalDeps(deps({ mentions: [mention("CRWD", 21, 1)], fetchMentions: async () => { calls++; return [mention("CRWD", 21, 1)]; } }));
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW * 1000);
      await getSignals();
      await getSignals();
      expect(calls).toBe(1);
      vi.setSystemTime((NOW + 121) * 1000);
      await getSignals();
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
      _setSignalDeps(null);
    }
  });

  it("재계산이 실패하면 직전 결과를 준다", async () => {
    let fail = false;
    _setSignalDeps(deps({ mentions: [], fetchMentions: async () => { if (fail) throw new Error("x"); return [mention("CRWD", 21, 1)]; } }));
    vi.useFakeTimers();
    const err = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      vi.setSystemTime(NOW * 1000);
      await getSignals();
      fail = true;
      vi.setSystemTime((NOW + 300) * 1000);
      expect((await getSignals()).items.map(i => i.ticker)).toEqual(["CRWD"]);
    } finally {
      vi.useRealTimers();
      err.mockRestore();
      _setSignalDeps(null);
    }
  });
});

describe("getMentionLive — 지도 실시간 점 (폴러 결과만 쓴다)", () => {
  const ms = () => [mention("CRWD", 21, 1), mention("NVDA", 558, 404), mention("IONQ", 7, null), mention("LOW", 2, 1)];

  it("계산 전이면 빈 결과", () => {
    expect(getMentionLive(["NVDA"])).toEqual({ ts: 0, changed_at: 0, m: {} });
  });

  it("요청한 종목 + 신호·관찰 종목의 [언급, 평소, 순위, 등급]", async () => {
    await computeSignals(deps({ mentions: ms(), quotes: { CRWD: { day_change_pct: 7.4 }, IONQ: { day_change_pct: 7 } } }), NOW * 1000);
    const live = getMentionLive(["NVDA", "LOW", "ZZZ"]);
    expect(live.ts).toBe(NOW);
    expect(live.m).toEqual({
      CRWD: [21, 1, 1, "s"],   // 신호는 요청 안 해도 들어온다
      NVDA: [558, 404, 2, "-"],
      IONQ: [7, 0, 3, "w"],    // 24시간 전 값 없음 → 평소 0
    });
    // 언급 3 미만(LOW)·목록에 없는 종목(ZZZ)은 없다
    expect(live.m.LOW).toBeUndefined();
  });

  it("조회는 업스트림을 부르지 않는다", async () => {
    const fetchMentions = vi.fn(async () => ms());
    await computeSignals(deps({ mentions: ms(), fetchMentions }), NOW * 1000);
    for (let i = 0; i < 5; i++) getMentionLive(["NVDA"]);
    expect(fetchMentions).toHaveBeenCalledTimes(1);
  });

  it("changed_at 은 언급 값이 실제로 바뀐 계산 시각", async () => {
    await computeSignals(deps({ mentions: ms() }), NOW * 1000);
    await computeSignals(deps({ mentions: ms() }), (NOW + 90) * 1000);
    expect(getMentionLive([])).toMatchObject({ ts: NOW + 90, changed_at: NOW });
    const m2 = ms(); m2[1] = mention("NVDA", 560, 404);
    await computeSignals(deps({ mentions: m2 }), (NOW + 180) * 1000);
    expect(getMentionLive([])).toMatchObject({ ts: NOW + 180, changed_at: NOW + 180 });
  });
});

describe("refreshLive — 장외 시간 실시간 점(언급만)", () => {
  it("시세를 조회하지 않고, 신호 결과는 그대로 둔다", async () => {
    const fetchQuotes = vi.fn(async (t: string[]) => new Map(t.map(x => [x, quote()])));
    _setSignalDeps(deps({ mentions: [mention("CRWD", 21, 1)], fetchQuotes }));
    const before = await getSignals();
    fetchQuotes.mockClear();
    await refreshLive(deps({ mentions: [mention("CRWD", 25, 1)], fetchQuotes }), (NOW + 120) * 1000);
    expect(fetchQuotes).not.toHaveBeenCalled();
    expect(getMentionLive([]).m.CRWD).toEqual([25, 1, 1, "s"]);
    expect((await getSignals()).items.map(i => i.mentions)).toEqual(before.items.map(i => i.mentions));
    _setSignalDeps(null);
  });

  it("직전 판정 상태로 히스테리시스를 적용한다(상태는 바꾸지 않는다)", async () => {
    await computeSignals(deps({ mentions: [mention("CRWD", 21, 1)] }), NOW * 1000);
    // M=15, 평소 5: 새 판정은 없지만 직전이 강이고 ×2 이상·M ≥ 14 → 강 유지
    await refreshLive(deps({ mentions: [mention("CRWD", 15, 5)] }), (NOW + 120) * 1000);
    expect(getMentionLive([]).m.CRWD).toEqual([15, 5, 1, "s"]);
    // 직전 상태가 없으면 같은 값도 신호 아님
    _resetSignalState();
    await refreshLive(deps({ mentions: [mention("CRWD", 15, 5)] }), (NOW + 240) * 1000);
    expect(getMentionLive(["CRWD"]).m.CRWD).toEqual([15, 5, 1, "-"]);
  });
});

describe("다른 출처(Tradestie)로 계산할 때", () => {
  const ALT = { id: "tradestie" as const, reason: "error" as const, since: null, updated: null };
  const altTable = (rows: Array<[string, number]>) => ({ snapCount: 168, days: 7, byTicker: new Map(rows) });
  const bare = (ticker: string, mentions: number): MentionItem => ({ rank: 1, ticker, mentions, upvotes: null });

  it("출처를 응답에 밝히고, 이벤트 이력에는 쓰지 않는다", async () => {
    const p = await computeSignals(deps({ mentions: [bare("ORCL", 62)], baseline: () => altTable([["ORCL", 3]]) }), NOW * 1000, ALT);
    expect(p.source).toEqual(ALT);
    expect(p.items.map(i => i.ticker)).toEqual(["ORCL"]);
    expect(p.events).toEqual([]);
    expect(recentEvents(getDb()!, NOW)).toEqual([]);
  });

  it("하루가 덜 지나 전체가 적어도 시장 배수로 평소를 낮추지 않는다 — 가짜 급증 방지", async () => {
    const names = Array.from({ length: 40 }, (_, i) => `T${String.fromCharCode(65 + (i % 26))}${i > 25 ? "X" : "Y"}`);
    const p = await computeSignals(deps({ mentions: names.map(n => bare(n, 10)), baseline: () => altTable(names.map(n => [n, 40])) }), NOW * 1000, ALT);
    expect(p.baseline.market_factor).toBe(1);
    expect(p.items).toEqual([]);
  });

  it("출처가 바뀌면 앞 출처의 등급·한 시간 전 값·실시간 점을 이어받지 않는다", async () => {
    await computeSignals(deps({ mentions: [mention("CRWD", 300, 10)] }), NOW * 1000);
    expect(getMentionLive([]).m.CRWD).toBeDefined();
    // CRWD 18 : 평소 8 — 새로 켜질 만큼은 아니고, 이전 등급이 남아 있으면 유지되는 값
    const p = await computeSignals(deps({ mentions: [bare("CRWD", 18), bare("ORCL", 62)], baseline: () => altTable([["CRWD", 8]]) }), (NOW + H) * 1000, ALT);
    expect(p.items.map(i => i.ticker)).toEqual(["ORCL"]);
    expect(getMentionLive(["CRWD"]).m).toEqual({});
    const back = await computeSignals(deps({ mentions: [mention("ORCL", 400, 10)] }), (NOW + 2 * H) * 1000);
    expect(back.items[0].accel_1h).toBeNull();
    expect(back.source.id).toBe("apewisdom");
  });

  it("다른 출처를 쓰는 동안에는 장외 실시간 점도 새로 그리지 않는다", async () => {
    await computeSignals(deps({ mentions: [bare("ORCL", 62)], baseline: () => altTable([]) }), NOW * 1000, ALT);
    await refreshLive(deps({ mentions: [mention("CRWD", 300, 10)] }), (NOW + H) * 1000);
    expect(getMentionLive(["CRWD"]).m).toEqual({});
  });
});
