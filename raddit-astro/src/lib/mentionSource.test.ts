import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getDb } from "./db";
import {
  _resetMentionSource, APEWISDOM_OK, collectAlt, fallbackEnabled, parseTradestie, priorWeekdays, resolveMentions,
  tradestieBaseline, FROZEN_SEC, type SourceDeps,
} from "./mentionSource";
import type { MentionItem } from "./upstream";

const T0 = Date.UTC(2026, 11, 29, 15); // 화요일
const HOUR = 3_600_000;
const ape = (n = 100): MentionItem[] => Array.from({ length: 20 }, (_, i) => ({ rank: i + 1, ticker: `A${i}`, mentions: n - i, upvotes: 1 }));
const alt = (): MentionItem[] => [{ rank: 1, ticker: "SPY", mentions: 9, upvotes: null }];
const deps = (o: Partial<SourceDeps> = {}): SourceDeps => ({ primary: async () => ape(), alternate: async () => alt(), enabled: true, nowMs: T0, ...o });
const down = async (): Promise<MentionItem[]> => { throw new Error("ape down"); };

beforeEach(() => _resetMentionSource());

describe("fallbackEnabled", () => {
  it("값이 없으면 꺼져 있고 아는 출처 이름일 때만 켜진다", () => {
    expect(fallbackEnabled({})).toBe(false);
    expect(fallbackEnabled({ MENTION_FALLBACK: "1" })).toBe(false);
    expect(fallbackEnabled({ MENTION_FALLBACK: "tradestie" })).toBe(true);
  });
});

describe("parseTradestie", () => {
  it("많은 순으로 순위를 매기고, 주지 않는 값(업보트·하루 전)은 0 이 아니라 비워 둔다", () => {
    const out = parseTradestie([
      { ticker: "MU", no_of_comments: 3, sentiment: "Bullish", sentiment_score: 0.1 },
      { ticker: "SPY", no_of_comments: 7 },
    ]);
    expect(out).toEqual([{ rank: 1, ticker: "SPY", mentions: 7, upvotes: null }, { rank: 2, ticker: "MU", mentions: 3, upvotes: null }]);
  });
  it("모양이 어긋난 행과 겹친 종목은 버린다", () => {
    const out = parseTradestie([
      { ticker: "SPY", no_of_comments: 7 }, { ticker: "SPY", no_of_comments: 2 }, { ticker: "<b>", no_of_comments: 5 },
      { ticker: "X", no_of_comments: "4" }, { ticker: "Y", no_of_comments: 0 }, null,
    ]);
    expect(out.map(i => i.ticker)).toEqual(["SPY"]);
  });
  it("언급 수가 같으면 티커순 — 원천이 응답마다 순서를 섞어도 순위가 흔들리지 않는다", () => {
    const a = parseTradestie([{ ticker: "MU", no_of_comments: 3 }, { ticker: "DJT", no_of_comments: 3 }]);
    const b = parseTradestie([{ ticker: "DJT", no_of_comments: 3 }, { ticker: "MU", no_of_comments: 3 }]);
    expect(a).toEqual(b);
  });
  it("배열이 아니면 던진다", () => expect(() => parseTradestie({ error: "x" })).toThrow());
});

describe("resolveMentions", () => {
  it("꺼져 있으면 ApeWisdom 실패를 그대로 던지고 다른 출처를 부르지 않는다", async () => {
    const alternate = vi.fn(async () => alt());
    await expect(resolveMentions("all-stocks", "stocks", deps({ enabled: false, primary: down, alternate }))).rejects.toThrow("ape down");
    expect(alternate).not.toHaveBeenCalled();
  });
  it("정상이면 ApeWisdom 을 쓰고 다른 출처를 부르지 않는다", async () => {
    const alternate = vi.fn(async () => alt());
    const r = await resolveMentions("all-stocks", "stocks", deps({ alternate }));
    expect(r.source).toEqual(APEWISDOM_OK);
    expect(alternate).not.toHaveBeenCalled();
  });
  it("실패하면 다음 출처로 넘어가고 이유를 밝힌다", async () => {
    const r = await resolveMentions("all-stocks", "stocks", deps({ primary: down }));
    expect(r.source).toMatchObject({ id: "tradestie", reason: "error" });
    expect(r.items).toEqual(alt());
  });
  it("200 으로 빈 목록이 와도 멈춘 것으로 본다", async () => {
    const r = await resolveMentions("all-stocks", "stocks", deps({ primary: async () => [] }));
    expect(r.source).toMatchObject({ id: "tradestie", reason: "empty" });
  });
  it("같은 값이 3시간 이어지면 굳은 것으로 보고, 값이 바뀌면 바로 돌아온다", async () => {
    const first = await resolveMentions("all-stocks", "stocks", deps());
    expect(first.source.id).toBe("apewisdom");
    expect((await resolveMentions("all-stocks", "stocks", deps({ nowMs: T0 + FROZEN_SEC * 1000 - 1000 }))).source.id).toBe("apewisdom");
    const r = await resolveMentions("all-stocks", "stocks", deps({ nowMs: T0 + FROZEN_SEC * 1000 }));
    expect(r.source).toMatchObject({ id: "tradestie", reason: "frozen", since: T0 / 1000 });
    const back = await resolveMentions("all-stocks", "stocks", deps({ nowMs: T0 + 4 * HOUR, primary: async () => ape(101) }));
    expect(back.source).toEqual(APEWISDOM_OK);
  });
  it("다음 출처가 다루지 않는 서브레딧·코인에는 다른 출처 값을 끼워 넣지 않는다", async () => {
    await expect(resolveMentions("pennystocks", "stocks", deps({ primary: down }))).rejects.toThrow("ape down");
    await expect(resolveMentions("all-crypto", "crypto", deps({ primary: down }))).rejects.toThrow("ape down");
  });
  it("작은 서브레딧은 원래 값이 잘 안 바뀐다 — 굳었는지는 전체 목록으로만 판단한다", async () => {
    await resolveMentions("pennystocks", "stocks", deps());
    expect((await resolveMentions("pennystocks", "stocks", deps({ nowMs: T0 + 5 * HOUR }))).source.reason).toBeNull();
    await resolveMentions("all-stocks", "stocks", deps());
    await resolveMentions("all-stocks", "stocks", deps({ nowMs: T0 + 5 * HOUR }));
    expect((await resolveMentions("pennystocks", "stocks", deps({ nowMs: T0 + 5 * HOUR }))).source).toMatchObject({ id: "apewisdom", reason: "frozen" });
  });
  it("다음 출처도 비었으면: 실패는 원래 오류를, 굳은 값은 굳었다는 표시와 함께 준다", async () => {
    const alternate = async () => [];
    await expect(resolveMentions("all-stocks", "stocks", deps({ primary: down, alternate }))).rejects.toThrow("ape down");
    await resolveMentions("all-stocks", "stocks", deps());
    const r = await resolveMentions("all-stocks", "stocks", deps({ alternate, nowMs: T0 + 5 * HOUR }));
    expect(r.source).toMatchObject({ id: "apewisdom", reason: "frozen" });
  });
});

describe("다음 출처의 값이 언제 것인지", () => {
  const at = (h: number, items: MentionItem[]) => resolveMentions("all-stocks", "stocks", deps({ primary: down, alternate: async () => items, nowMs: T0 + h * HOUR }));
  const more = (): MentionItem[] => [{ rank: 1, ticker: "SPY", mentions: 12, upvotes: null }];
  it("바뀌는 것을 본 적이 없으면 모른다고 두고, 본 뒤에는 그 시각을 준다", async () => {
    expect((await at(0, alt())).source.updated).toBeNull();
    expect((await at(1, alt())).source.updated).toBeNull();
    expect((await at(2, more())).source.updated).toBe(T0 / 1000 + 2 * 3600);
    expect((await at(5, more())).source.updated).toBe(T0 / 1000 + 2 * 3600);
  });
  it("한동안 안 보다가 달라진 값을 만나면 언제 바뀌었는지 모른다", async () => {
    await at(0, alt());
    expect((await at(9, more())).source.updated).toBeNull();
  });
  it("하루 내내 그대로면 이 출처도 멈춘 것으로 보고 쓰지 않는다", async () => {
    await at(0, alt());
    expect((await at(23, alt())).source.id).toBe("tradestie");
    await expect(at(24, alt())).rejects.toThrow("ape down");
    expect((await at(25, more())).source.id).toBe("tradestie");
  });
});

describe("tradestieBaseline — 같은 출처의 지난 평일로만 평소값을 낸다", () => {
  it("오늘과 주말을 뺀 최근 평일 7개를 고른다", () => {
    expect(priorWeekdays(T0, 7)).toEqual(["2026-12-28", "2026-12-25", "2026-12-24", "2026-12-23", "2026-12-22", "2026-12-21", "2026-12-18"]);
  });
  it("UTC 로 날이 넘어가도 미국 동부로 아직 안 끝난 날은 넣지 않는다", () => {
    expect(priorWeekdays(Date.UTC(2026, 11, 30, 2), 1)).toEqual(["2026-12-28"]);
  });
  it("목록에 없던 날은 0 으로 평균하고, 휴장 등으로 빈 날은 분모에서 뺀다", async () => {
    const byDay: Record<string, MentionItem[]> = {
      "2026-12-28": [{ rank: 1, ticker: "MU", mentions: 30, upvotes: null }],
      "2026-12-24": [{ rank: 1, ticker: "SPY", mentions: 6, upvotes: null }],
      "2026-12-23": [{ rank: 1, ticker: "SPY", mentions: 3, upvotes: null }],
    };
    const b = await tradestieBaseline(T0, async d => byDay[d] ?? []);
    expect(b.byTicker.get("MU")).toBe(10);
    expect(b.byTicker.get("SPY")).toBe(3);
    expect(b.days).toBe(3);
  });
  it("쓸 수 있는 날이 3일보다 적으면 던진다 — 평소값 없이 급증을 만들지 않는다", async () => {
    await expect(tradestieBaseline(T0, async d => (d === "2026-12-28" ? alt() : []))).rejects.toThrow();
  });
});

describe("collectAlt — 출처별로 따로 쌓는다", () => {
  beforeEach(() => { process.env.RADDIT_DB_PATH = ":memory:"; closeDb(); });
  afterEach(() => { closeDb(); delete process.env.RADDIT_DB_PATH; });
  it("mention_snap 은 건드리지 않고, 같은 시각에 두 번 돌아도 한 벌만 남는다", async () => {
    const db = getDb()!;
    expect(await collectAlt(db, async () => alt(), T0 + 5000)).toBe(1);
    await collectAlt(db, async () => alt(), T0 + 9000);
    expect(db.prepare("SELECT source, ts, ticker, rank, mentions FROM mention_alt_snap").all().map(r => ({ ...r })))
      .toEqual([{ source: "tradestie", ts: T0 / 1000, ticker: "SPY", rank: 1, mentions: 9 }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM mention_snap").get()).toMatchObject({ n: 0 });
  });
});
