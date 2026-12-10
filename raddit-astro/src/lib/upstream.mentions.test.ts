import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchMentions, _resetMentionsCache } from "./upstream";

/** ApeWisdom 페이지 응답을 흉내 내는 fetch. failPages 에 든 페이지는 503. */
function mockApe(pages: number, failPages: number[] = []) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: string) => {
    calls.push(url);
    const page = Number(url.match(/page\/(\d+)/)![1]);
    if (failPages.includes(page)) return new Response("x", { status: 503 });
    const results = [{ rank: page, ticker: `T${page}`, mentions: 100 - page, upvotes: 1 }];
    return Response.json({ count: pages, pages, current_page: page, results });
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls };
}

describe("fetchMentions — 공유 캐시 (B-3)", () => {
  beforeEach(() => _resetMentionsCache());
  afterEach(() => vi.unstubAllGlobals());

  it("60초 안의 두 번째 호출은 ApeWisdom 을 다시 부르지 않는다", async () => {
    const { fn } = mockApe(3);
    await fetchMentions("all-stocks");
    await fetchMentions("all-stocks");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("동시에 들어온 호출도 한 번만 부른다", async () => {
    const { fn } = mockApe(3);
    await Promise.all([fetchMentions("all-stocks"), fetchMentions("all-stocks")]);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("호출자마다 별개 객체를 받는다 — 한쪽의 변형(quote 부착)이 다른 쪽에 새지 않는다", async () => {
    mockApe(2);
    const a = await fetchMentions("all-stocks");
    a[0].quote = { price: 1, day_change_pct: null, volume: null };
    const b = await fetchMentions("all-stocks");
    expect(b[0].quote).toBeUndefined();
  });

  it("필터·시장이 다르면 따로 캐시한다", async () => {
    const { fn } = mockApe(1);
    await fetchMentions("all-stocks");
    await fetchMentions("all-crypto", "crypto");
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe("fetchMentions — 페이지 일부 실패 허용 (B-3)", () => {
  beforeEach(() => _resetMentionsCache());
  afterEach(() => vi.unstubAllGlobals());

  it("2페이지 이후 일부가 실패해도 받은 만큼 돌려준다", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockApe(4, [3]);
    const items = await fetchMentions("all-stocks");
    expect(items.map(i => i.ticker)).toEqual(["T1", "T2", "T4"]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("일부 실패한 결과는 짧게만 캐시한다 (다음 호출은 곧 다시 시도)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const { fn } = mockApe(3, [2]);
      await fetchMentions("all-stocks");
      expect(fn).toHaveBeenCalledTimes(3);
      vi.setSystemTime(Date.now() + 15_000);
      await fetchMentions("all-stocks");
      expect(fn.mock.calls.length).toBeGreaterThan(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("1페이지가 실패하면 던진다", async () => {
    mockApe(3, [1]);
    await expect(fetchMentions("all-stocks")).rejects.toThrow();
  });
});

describe("fetchMentions — 종목명 HTML 엔티티 (#174)", () => {
  beforeEach(() => _resetMentionsCache());
  afterEach(() => vi.unstubAllGlobals());

  it("ApeWisdom 이 이스케이프한 name 을 풀어서 준다 — 목록·신호 공통", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      pages: 1, results: [{ rank: 1, ticker: "DJT", name: "Trump Media &amp; Technology Group", mentions: 8, upvotes: 1 }],
    })));
    const [it0] = await fetchMentions("all-stocks");
    expect(it0.name).toBe("Trump Media & Technology Group");
  });
});

describe("fetchMentions — 페이지 경계 중복 제거", () => {
  beforeEach(() => _resetMentionsCache());
  afterEach(() => vi.unstubAllGlobals());

  /**
   * 실측(2026-12-10): ApeWisdom 은 언급 수가 같은 종목들의 순서를 페이지 요청마다 다르게 정해,
   * 동점 구간이 페이지 경계에 걸리면 같은 종목이 1·2페이지에 모두 실린다
   * (BULL 1p rank 96 · 2p rank 114, LAES 97 · 113). 그대로 이어 붙이면 /api/data 에 두 번 나온다.
   */
  it("두 페이지에 같은 티커가 실리면 한 번만, 순위가 앞선 쪽으로 남긴다", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const page = Number(url.match(/page\/(\d+)/)![1]);
      const results = page === 1
        ? [
          { rank: 1, ticker: "TSLA", mentions: 50, upvotes: 9 },
          { rank: 96, ticker: "BULL", mentions: 4, upvotes: 8 },
          { rank: 97, ticker: "LAES", mentions: 4, upvotes: 3 },
        ]
        : [
          { rank: 113, ticker: "LAES", mentions: 4, upvotes: 3 },
          { rank: 114, ticker: "BULL", mentions: 4, upvotes: 8 },
          { rank: 120, ticker: "AAA", mentions: 3, upvotes: 1 },
        ];
      return Response.json({ count: 6, pages: 2, current_page: page, results });
    }));
    const items = await fetchMentions("all-stocks");
    expect(items.map(i => i.ticker)).toEqual(["TSLA", "BULL", "LAES", "AAA"]);
    expect(items.find(i => i.ticker === "BULL")!.rank).toBe(96);
    expect(items.find(i => i.ticker === "LAES")!.rank).toBe(97);
  });

  it("뒤 페이지 쪽 순위가 앞서면 그 항목(필드 전체)으로 바꾼다", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const page = Number(url.match(/page\/(\d+)/)![1]);
      const results = page === 1
        ? [{ rank: 96, ticker: "BULL", mentions: 4, upvotes: 8 }]
        : [{ rank: 90, ticker: "BULL", mentions: 5, upvotes: 11, rank_24h_ago: 150 }];
      return Response.json({ count: 2, pages: 2, current_page: page, results });
    }));
    const items = await fetchMentions("all-stocks");
    expect(items).toEqual([{ rank: 90, ticker: "BULL", mentions: 5, upvotes: 11, rank_24h_ago: 150 }]);
  });
});
