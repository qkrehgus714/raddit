import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const quoted = vi.hoisted(() => vi.fn());
vi.mock("./upstream", async (orig) => ({
  ...(await orig<typeof import("./upstream")>()),
  fetchMentions: async () => { throw new Error("ape down"); },
  attachQuotesBatch: async (items: any[]) => { quoted(); for (const i of items) i.quote = { price: 3, type: "EQUITY" }; },
  attachBidAskBatch: async () => {},
}));
import { getData } from "./services";
import { _resetMentionSource } from "./mentionSource";

describe("getData — 출처 넘기기", () => {
  beforeEach(() => {
    _resetMentionSource();
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      if (!String(u).startsWith("https://tradestie.com/v1/apps/reddit")) throw new Error(`뜻밖의 요청 ${u}`);
      return Response.json([{ ticker: "SPY", no_of_comments: 7 }, { ticker: "MU", no_of_comments: 4 }]);
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("기본값(꺼짐)에서는 지금처럼 실패한다", async () => {
    await expect(getData("all-stocks", 5, 2)).rejects.toThrow("ape down");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("켜면 다음 출처 목록과 출처 이름을 함께 준다", async () => {
    vi.stubEnv("MENTION_FALLBACK", "tradestie");
    const d = await getData("all-stocks", 0, 2);
    expect(d.items.map(i => i.ticker)).toEqual(["SPY", "MU"]);
    expect(d.source).toMatchObject({ id: "tradestie", reason: "error" });
  });
});
