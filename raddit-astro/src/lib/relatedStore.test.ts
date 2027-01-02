import { beforeEach, describe, expect, it, vi } from "vitest";
import { _resetRelated, peekRelated, refreshRelated } from "./relatedStore";

const NOW = Date.parse("2026-12-30T14:00:00Z"), SEC = NOW / 1000;
const T = [{ ticker: "TSLA", name: "Tesla, Inc.", first_seen: SEC }];
const art = { title: "Tesla Recalls Cars", url: "https://finance.yahoo.com/x", publisher: "Reuters", ts: SEC - 60, relatedTickers: ["TSLA"] };

describe("관련 소식 보관", () => {
  beforeEach(_resetRelated);

  it("조회는 요청을 만들지 않는다 — 받기 전에는 확인 중", () => {
    expect(peekRelated("TSLA")).toEqual({ status: "pending", item: null });
  });

  it("찾은 것은 30분, 못 찾은 것은 5분 동안 다시 받지 않는다", async () => {
    const news = vi.fn(async () => [art]);
    for (const m of [0, 6, 29]) await refreshRelated(T, { news, filings: null }, NOW + m * 60_000);
    expect(news).toHaveBeenCalledTimes(1);
    expect(peekRelated("TSLA").item?.title).toBe("Tesla Recalls Cars");
    _resetRelated();
    const none = vi.fn(async () => []);
    for (const m of [0, 4, 6]) await refreshRelated(T, { news: none, filings: null }, NOW + m * 60_000);
    expect(none).toHaveBeenCalledTimes(2);
  });

  it("출처가 실패하면 던지지 않고, 없음이 아니라 실패로 둔다", async () => {
    const news = async () => { throw new Error("503"); };
    await refreshRelated(T, { news, filings: null }, NOW);
    expect(peekRelated("TSLA").status).toBe("error");
    _resetRelated();
    await refreshRelated(T, { news: async () => [], filings: news }, NOW);
    expect(peekRelated("TSLA").status).toBe("error");
  });

  it("한 번 찾은 소식은 새 기사에 밀려도 남고, 뉴스가 실패해도 공시로 채운다", async () => {
    await refreshRelated(T, { news: async () => [art], filings: null }, NOW);
    await refreshRelated(T, { news: async () => [], filings: null }, NOW + 31 * 60_000);
    expect(peekRelated("TSLA").status).toBe("found");
    _resetRelated();
    await refreshRelated(T, {
      news: async () => { throw new Error("503"); },
      filings: async () => [{ form: "8-K", date: "2026-12-30", docDesc: null, url: "https://www.sec.gov/x", items: "2.02" }],
    }, NOW);
    expect(peekRelated("TSLA").item?.kind).toBe("filing");
  });

  it("첫 포착 시각이 없으면 처음 본 때를 계속 쓴다", async () => {
    const t = [{ ...T[0], first_seen: null }];
    const news = vi.fn(async () => [art]);
    await refreshRelated(t, { news, filings: null }, NOW);
    await refreshRelated(t, { news, filings: null }, NOW + 60_000);
    expect(news).toHaveBeenCalledTimes(1);
  });

  it("회사 이름을 모른 채 못 찾은 것은 없음이 아니고, 이름을 알게 되면 바로 다시 본다", async () => {
    const news = vi.fn(async () => [art]);
    await refreshRelated([{ ...T[0], name: null }], { news, filings: null }, NOW);
    expect(peekRelated("TSLA").status).toBe("pending");
    await refreshRelated(T, { news, filings: null }, NOW + 90_000);
    expect(peekRelated("TSLA").status).toBe("found");
  });
});
