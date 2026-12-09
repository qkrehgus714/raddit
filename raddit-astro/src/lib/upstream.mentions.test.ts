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
