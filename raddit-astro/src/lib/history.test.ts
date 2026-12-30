import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { closeDb, getDb, isDbReady } from "./db";
import {
  collectOnce, dedupeByTicker, HISTORY, historyCollectEnabled, hourBucket, nextDelayMs, recentTickers,
  saveMentionSnap, saveQuoteSnap, type CollectDeps,
} from "./history";
import type { MentionItem, SpikeQuote } from "./upstream";

const HOUR = 3_600_000;

/** 2026-08-21 13:00:00 UTC */
const H13 = Date.UTC(2026, 7, 21, 13, 0, 0);

/**
 * 절대 열 수 없는 경로 — 부모가 디렉터리가 아니라 파일이다.
 * (없는 드라이브 문자를 쓰면 머신에 따라 매핑돼 있어 열려버린다.)
 */
function unopenablePath(): string {
  const dir = mkdtempSync(join(tmpdir(), "raddit-hist-"));
  const file = join(dir, "not-a-dir");
  writeFileSync(file, "");
  return join(file, "raddit.db");
}

const mention = (ticker: string, rank: number, mentions: number): MentionItem =>
  ({ rank, ticker, mentions, upvotes: mentions * 10, mentions_24h_ago: mentions - 5, rank_24h_ago: rank + 2 });

const quote = (price: number, over: Partial<SpikeQuote> = {}): SpikeQuote => ({
  price, ext_price: null, volume: 1_000, avg_vol_10d: 5_000,
  market_state: "REGULAR", name: "X", day_change_pct: 1.5, regular_time: null,
  bid: price - 0.02, ask: price + 0.03, bid_size: 400, ask_size: 700, quote_type: "EQUITY", ...over,
});

beforeEach(() => {
  process.env.RADDIT_DB_PATH = ":memory:";
  closeDb();
});
afterEach(() => {
  closeDb();
  delete process.env.RADDIT_DB_PATH;
});

describe("hourBucket — 정시 내림", () => {
  it("같은 시간대의 어느 순간이든 같은 값", () => {
    expect(hourBucket(H13 + 4_000)).toBe(hourBucket(H13 + HOUR - 1));
  });

  it("정시 epoch sec 로 떨어진다", () => {
    expect(hourBucket(H13 + 57_000)).toBe(H13 / 1000);
  });

  it("다음 시간대는 3600 크다", () => {
    expect(hourBucket(H13 + HOUR) - hourBucket(H13)).toBe(3600);
  });
});

describe("스키마", () => {
  it("두 테이블이 생성된다", () => {
    const db = getDb()!;
    expect(db).not.toBeNull();
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
      .map((r: any) => r.name);
    expect(names).toContain("mention_snap");
    expect(names).toContain("quote_snap");
  });

  it("DB 를 열 수 없으면 null 이고 예외를 던지지 않는다", () => {
    closeDb();
    process.env.RADDIT_DB_PATH = unopenablePath();
    expect(() => getDb()).not.toThrow();
    expect(getDb()).toBeNull();
    expect(isDbReady()).toBe(false);
  });
});

describe("saveMentionSnap", () => {
  it("행을 쓰고 개수를 돌려준다", () => {
    const db = getDb()!;
    const n = saveMentionSnap(db, 1000, [mention("ASTS", 1, 100), mention("GEVO", 2, 50)]);
    expect(n).toBe(2);
    const rows = db.prepare("SELECT * FROM mention_snap ORDER BY rank").all() as any[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ ts: 1000, ticker: "ASTS", rank: 1, mentions: 100, upvotes: 1000 });
    expect(rows[0].mentions_24h_ago).toBe(95);
  });

  it("같은 (ts, ticker) 를 두 번 넣어도 행이 하나 — 재실행 안전", () => {
    const db = getDb()!;
    saveMentionSnap(db, 1000, [mention("ASTS", 1, 100)]);
    saveMentionSnap(db, 1000, [mention("ASTS", 1, 140)]);
    const rows = db.prepare("SELECT * FROM mention_snap").all() as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].mentions).toBe(140); // 나중 값으로 덮인다
  });

  it("다른 ts 는 별개 행", () => {
    const db = getDb()!;
    saveMentionSnap(db, 1000, [mention("ASTS", 1, 100)]);
    saveMentionSnap(db, 4600, [mention("ASTS", 1, 120)]);
    expect(db.prepare("SELECT COUNT(*) c FROM mention_snap").get()).toMatchObject({ c: 2 });
  });
});

describe("saveQuoteSnap", () => {
  it("행을 쓰고 일간 등락률을 보존한다", () => {
    const db = getDb()!;
    const n = saveQuoteSnap(db, 1000, new Map([["ASTS", quote(4.12)]]));
    expect(n).toBe(1);
    const row = db.prepare("SELECT * FROM quote_snap").get() as any;
    expect(row).toMatchObject({ ts: 1000, ticker: "ASTS", price: 4.12, market_state: "REGULAR" });
    expect(row.day_change_pct).toBeCloseTo(1.5, 5);
  });

  it("같은 (ts, ticker) 재삽입은 덮어쓴다", () => {
    const db = getDb()!;
    saveQuoteSnap(db, 1000, new Map([["ASTS", quote(4.12)]]));
    saveQuoteSnap(db, 1000, new Map([["ASTS", quote(4.55)]]));
    const rows = db.prepare("SELECT * FROM quote_snap").all() as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].price).toBeCloseTo(4.55, 5);
  });

  it("장외·야간 가격을 세션과 함께 저장한다 (N7)", () => {
    const db = getDb()!;
    saveQuoteSnap(db, 1000, new Map([
      ["SOXS", quote(4.12, { ext_price: 4.3, market_state: "OVERNIGHT" })],
      ["ASTS", quote(5, { ext_price: null })],
    ]));
    const rows = db.prepare("SELECT ticker, ext_price, market_state FROM quote_snap ORDER BY ticker").all();
    expect(rows).toEqual([
      { ticker: "ASTS", ext_price: null, market_state: "REGULAR" },
      { ticker: "SOXS", ext_price: 4.3, market_state: "OVERNIGHT" },
    ]);
  });

  it("호가를 저장한다 — 체결 모델이 스프레드를 알아야 한다", () => {
    const db = getDb()!;
    saveQuoteSnap(db, 1000, new Map([["ASTS", quote(4.12)]]));
    const row = db.prepare("SELECT bid, ask, bid_size, ask_size FROM quote_snap").get() as any;
    expect(row.bid).toBeCloseTo(4.10, 5);
    expect(row.ask).toBeCloseTo(4.15, 5);
    expect(row).toMatchObject({ bid_size: 400, ask_size: 700 });
  });

  it("호가가 없는 종목도 가격만 있으면 저장한다 (호가는 null)", () => {
    const db = getDb()!;
    const q = quote(2.0, { bid: null, ask: null, bid_size: null, ask_size: null });
    expect(saveQuoteSnap(db, 1000, new Map([["NOBID", q]]))).toBe(1);
    const row = db.prepare("SELECT * FROM quote_snap").get() as any;
    expect(row.bid).toBeNull();
    expect(row.price).toBeCloseTo(2.0, 5);
  });

  it("가격이 없는 종목은 건너뛴다", () => {
    const db = getDb()!;
    const q = { ...quote(1), price: null } as SpikeQuote;
    expect(saveQuoteSnap(db, 1000, new Map([["NOPE", q]]))).toBe(0);
  });
});

describe("dedupeByTicker — ApeWisdom 이 페이지 간 중복을 준다", () => {
  it("먼저 나온 쪽(언급 많은 쪽)을 남긴다", () => {
    const out = dedupeByTicker([
      mention("CRWV", 1, 300), mention("ASTS", 2, 200), mention("CRWV", 9, 120),
    ]);
    expect(out.map(x => x.ticker)).toEqual(["CRWV", "ASTS"]);
    expect(out[0].mentions).toBe(300);
  });

  it("중복이 없으면 그대로", () => {
    const src = [mention("A", 1, 10), mention("B", 2, 5)];
    expect(dedupeByTicker(src)).toEqual(src);
  });
});

describe("collectOnce", () => {
  const deps = (over: Partial<CollectDeps> = {}): CollectDeps => ({
    fetchMentions: async () => [mention("ASTS", 1, 100), mention("GEVO", 2, 50)],
    fetchSpikeQuotes: async () => new Map([["ASTS", quote(4.12)], ["GEVO", quote(1.37)]]),
    fetchOrderbooks: null,
    ...over,
  });

  it("언급과 시세를 같은 ts 로 저장한다", async () => {
    const r = await collectOnce(deps(), H13 + 12_000);
    expect(r).toMatchObject({ ts: H13 / 1000, mentions: 2, quotes: 2 });
    const db = getDb()!;
    const m = db.prepare("SELECT ts FROM mention_snap").all() as any[];
    const q = db.prepare("SELECT ts FROM quote_snap").all() as any[];
    expect(m[0].ts).toBe(q[0].ts);
  });

  it("시세 조회가 실패해도 언급은 남는다 — 들어간 만큼 남는다", async () => {
    const r = await collectOnce(
      deps({ fetchSpikeQuotes: async () => { throw new Error("yahoo down"); } }), H13);
    expect(r.mentions).toBe(2);
    expect(r.quotes).toBe(0);
    const db = getDb()!;
    expect(db.prepare("SELECT COUNT(*) c FROM mention_snap").get()).toMatchObject({ c: 2 });
    expect(db.prepare("SELECT COUNT(*) c FROM quote_snap").get()).toMatchObject({ c: 0 });
  });

  it("언급 조회가 실패하면 던진다 — 폴러가 받아 다음 주기에 재시도", async () => {
    await expect(collectOnce(
      deps({ fetchMentions: async () => { throw new Error("apewisdom down"); } }), H13),
    ).rejects.toThrow("apewisdom down");
  });

  // 2026-09-19 실측: ApeWisdom all-stocks 는 10페이지 926종목. 그중 $5 미만이 114개인데
  // 상위 200 에는 22개뿐이다 — 나머지 92개를 매시간 받아 놓고 버리고 있었다.
  it("ApeWisdom 이 준 목록을 전부 저장한다 (실측 926종목)", async () => {
    const all = Array.from({ length: 926 }, (_, i) => mention(`T${i}`, i + 1, 926 - i));
    const r = await collectOnce(deps({ fetchMentions: async () => all }), H13);
    expect(r.mentions).toBe(926);
  });

  it("상위 TOP_N 개까지만 저장한다", async () => {
    const n = HISTORY.TOP_N + 200;
    const many = Array.from({ length: n }, (_, i) => mention(`T${i}`, i + 1, n - i));
    const r = await collectOnce(deps({ fetchMentions: async () => many }), H13);
    expect(r.mentions).toBe(HISTORY.TOP_N);
  });

  it("중복 티커가 와도 보고한 수와 저장된 행 수가 일치한다", async () => {
    // 실제로 겪은 상황: 상위 200 안에 같은 티커가 두 번 들어와 196행만 남았다.
    // 중복을 자르기 **전에** 걸러야 TOP_N 이 그보다 적어지지 않는다.
    const n = HISTORY.TOP_N + 200;
    const many = Array.from({ length: n }, (_, i) => mention(`T${i}`, i + 1, n - i));
    many.splice(50, 0, mention("T3", 51, n - 50), mention("T7", 52, n - 51)); // 중복 2건 주입
    const r = await collectOnce(deps({ fetchMentions: async () => many }), H13);
    const db = getDb()!;
    const rows = db.prepare("SELECT COUNT(*) c FROM mention_snap").get() as any;
    expect(r.mentions).toBe(HISTORY.TOP_N);
    expect(rows.c).toBe(HISTORY.TOP_N); // 중복을 미리 걸렀으므로 어긋나지 않는다
  });

  it("DB 를 못 열면 조용히 건너뛴다 — 예외 없음", async () => {
    closeDb();
    process.env.RADDIT_DB_PATH = unopenablePath();
    const r = await collectOnce(deps(), H13);
    expect(r).toMatchObject({ ts: H13 / 1000, mentions: 0, quotes: 0 });
  });
});

describe("recentTickers — 상위에서 밀려난 종목을 계속 따라가기 위한 목록", () => {
  const seed = (ts: number, tickers: string[]) =>
    saveMentionSnap(getDb()!, ts, tickers.map((t, i) => mention(t, i + 1, 100 - i)));

  it("추적 창 안에 언급됐던 종목을 낸다", () => {
    const now = H13 / 1000;
    seed(now - 3 * 86400, ["ASTS", "GEVO"]);
    expect(recentTickers(getDb()!, now, 10).sort()).toEqual(["ASTS", "GEVO"]);
  });

  it("창 밖으로 나간 종목은 빼고 낸다", () => {
    const now = H13 / 1000;
    seed(now - 11 * 86400, ["OLD"]);
    seed(now - 2 * 86400, ["NEW"]);
    expect(recentTickers(getDb()!, now, 10)).toEqual(["NEW"]);
  });

  // 경계를 반쯤 열어 두면 "10일" 이 실제로는 9일이나 11일이 된다.
  it("정확히 창 시작 시각에 걸친 종목은 포함한다", () => {
    const now = H13 / 1000;
    seed(now - 10 * 86400, ["EDGE"]);
    expect(recentTickers(getDb()!, now, 10)).toEqual(["EDGE"]);
  });

  it("여러 시각에 거듭 등장해도 한 번만 낸다", () => {
    const now = H13 / 1000;
    seed(now - 3 * 86400, ["DUP"]);
    seed(now - 2 * 86400, ["DUP"]);
    seed(now - 1 * 86400, ["DUP"]);
    expect(recentTickers(getDb()!, now, 10)).toEqual(["DUP"]);
  });
});

describe("collectOnce — 생존 편향 방지", () => {
  const deps = (over: Partial<CollectDeps> = {}): CollectDeps => ({
    fetchMentions: async () => [mention("ASTS", 1, 100)],
    fetchSpikeQuotes: async () => new Map([["ASTS", quote(4.12)]]),
    fetchOrderbooks: null,
    ...over,
  });

  /** fetchSpikeQuotes 가 실제로 어떤 티커 목록을 받았는지 붙잡는다. */
  const capture = (over: Partial<CollectDeps> = {}) => {
    const seen: string[][] = [];
    const d = deps({
      fetchSpikeQuotes: async (tickers) => { seen.push(tickers); return new Map(); },
      ...over,
    });
    return { deps: d, seen };
  };

  it("상위에서 밀려난 종목도 시세 대상에 남는다", async () => {
    const now = H13 / 1000;
    // 3일 전에는 언급됐지만 이번 회차 상위에는 없는 종목
    saveMentionSnap(getDb()!, now - 3 * 86400, [mention("FALLEN", 7, 40)]);
    const c = capture();
    await collectOnce(c.deps, H13);
    expect(c.seen[0]).toContain("FALLEN");
    expect(c.seen[0]).toContain("ASTS");
  });

  it("추적 창을 지나면 시세 대상에서 빠진다", async () => {
    const now = H13 / 1000;
    saveMentionSnap(getDb()!, now - 11 * 86400, [mention("GONE", 7, 40)]);
    const c = capture();
    await collectOnce(c.deps, H13);
    expect(c.seen[0]).not.toContain("GONE");
  });

  it("상위 종목과 최근 종목이 겹쳐도 중복으로 요청하지 않는다", async () => {
    const now = H13 / 1000;
    saveMentionSnap(getDb()!, now - 2 * 86400, [mention("ASTS", 1, 90)]);
    const c = capture();
    await collectOnce(c.deps, H13);
    expect(c.seen[0].filter(t => t === "ASTS")).toHaveLength(1);
  });

  // 시세 대상을 넓히는 것이지 언급을 발명하는 것이 아니다. 밀려난 종목의
  // 언급이 없는 것은 결손이 아니라 "언급이 적다" 는 정보 자체다.
  it("언급 저장은 여전히 이번 회차 상위 종목만", async () => {
    const now = H13 / 1000;
    saveMentionSnap(getDb()!, now - 3 * 86400, [mention("FALLEN", 7, 40)]);
    const r = await collectOnce(deps(), H13);
    expect(r.mentions).toBe(1);
    const rows = getDb()!.prepare("SELECT ticker FROM mention_snap WHERE ts = ?").all(now) as any[];
    expect(rows.map(x => x.ticker)).toEqual(["ASTS"]);
  });
});

describe("nextDelayMs — 폴러가 정시 격자에서 밀리지 않게 한다", () => {
  const MIN = 60_000;
  /** 정시에서 m 분 s 초 지난 시각 */
  const past = (m: number, s = 0) => H13 + m * MIN + s * 1000;

  // 이게 이 함수의 존재 이유다. 예전 코드는 수집이 끝난 뒤 setTimeout(POLL_MS) 를
  // 걸어서 주기가 "1시간 + 수집 시간" 이 됐다. 실측 62.3분/회, 하루 55분씩 밀렸고
  // 밀림이 1시간을 넘는 순간 정시 버킷 하나가 통째로 건너뛰어졌다.
  it("성공 뒤에는 수집이 얼마나 걸렸든 다음 정시에 맞춘다", () => {
    expect(nextDelayMs(0, past(2, 18))).toBe(HOUR - (2 * MIN + 18_000) + HISTORY.HOUR_OFFSET_MS);
    expect(nextDelayMs(0, past(46))).toBe(HOUR - 46 * MIN + HISTORY.HOUR_OFFSET_MS);
  });

  it("어느 시각에 끝나든 다음 발동은 같은 정시 오프셋에 떨어진다", () => {
    for (const m of [0, 3, 17, 46, 59]) {
      const fireAt = past(m) + nextDelayMs(0, past(m));
      expect((fireAt - H13) % HOUR).toBe(HISTORY.HOUR_OFFSET_MS);
    }
  });

  it("정시 직후에 끝나도 같은 시각을 두 번 수집하지 않는다", () => {
    const fireAt = past(0, 5) + nextDelayMs(0, past(0, 5));
    expect(hourBucket(fireAt)).toBe(hourBucket(H13 + HOUR));
  });

  // 실제로 12-10 16시가 이렇게 비었다 — 15:59 기동 수집이 16:02 에 끝나 17시까지 기다렸다.
  it("수집이 정시를 넘겨 끝나면 새 시각 칸을 바로 수집한다", () => {
    const started = hourBucket(H13);
    const d = nextDelayMs(0, H13 + HOUR + 2 * MIN, started);
    expect(d).toBeLessThanOrEqual(1_000);
    // 정시 직후면 오프셋까지는 기다린다
    expect(nextDelayMs(0, H13 + HOUR + 5_000, started)).toBe(HISTORY.HOUR_OFFSET_MS - 5_000);
    // 같은 시각 안에서 끝났으면 그대로 다음 정시
    expect(nextDelayMs(0, past(3), started)).toBe(nextDelayMs(0, past(3)));
  });

  // 예전 코드는 failStreak >= 3 에서만 백오프를 걸었는데, 그 백오프(10분)가 정상
  // 주기(1시간)보다 짧았다. 그래서 1~2회 실패에는 재시도가 아예 없었고 그 시각
  // 버킷이 영구 손실됐다. 실제로 09-01 09시가 그렇게 비었다.
  it("첫 실패는 같은 시각 버킷 안에서 곧 재시도한다", () => {
    const d = nextDelayMs(1, past(2));
    expect(d).toBe(HISTORY.FAIL_RETRY_MS);
    expect(hourBucket(past(2) + d)).toBe(hourBucket(H13));
  });

  it("연속 실패마다 재시도 간격이 배로 늘어난다", () => {
    expect(nextDelayMs(1, past(0))).toBe(HISTORY.FAIL_RETRY_MS);
    expect(nextDelayMs(2, past(0))).toBe(HISTORY.FAIL_RETRY_MS * 2);
    expect(nextDelayMs(3, past(0))).toBe(HISTORY.FAIL_RETRY_MS * 4);
  });

  // 재시도가 정시를 넘어가면 다음 버킷을 늦추기만 하고 얻는 게 없다.
  it("재시도는 다음 정시를 넘지 않는다", () => {
    const d = nextDelayMs(5, past(58));
    expect(d).toBe(HOUR - 58 * MIN + HISTORY.HOUR_OFFSET_MS);
  });

  it("어떤 입력에도 양수를 돌려준다 — 0 이나 음수면 폴러가 폭주한다", () => {
    for (const streak of [0, 1, 2, 3, 10]) {
      for (const m of [0, 1, 30, 59]) {
        for (const s of [0, 30, 59]) {
          expect(nextDelayMs(streak, past(m, s))).toBeGreaterThan(0);
        }
      }
    }
  });
});

// D11 — 같은 서버에서 dev·prod 가 둘 다 수집하면 ApeWisdom·야후·토스 호출이 두 배가
// 된다(감사 A-7). 수집은 명시적으로 켠 환경 하나에서만 돈다.
describe("historyCollectEnabled — 수집은 명시적으로 켠 환경에서만", () => {
  it("HISTORY_COLLECT=1 이면 켠다", () => {
    expect(historyCollectEnabled({ HISTORY_COLLECT: "1" })).toBe(true);
  });
  it("값이 없으면 끈다 (기본 OFF)", () => {
    expect(historyCollectEnabled({})).toBe(false);
  });
  it("0 이나 그 밖의 값도 끈다", () => {
    expect(historyCollectEnabled({ HISTORY_COLLECT: "0" })).toBe(false);
    expect(historyCollectEnabled({ HISTORY_COLLECT: "yes" })).toBe(false);
  });
});
