import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 업스트림만 가짜로 바꾸고 services.ts 의 캐시 로직은 실제 코드로 돈다.
vi.mock("./upstream", async (importActual) => {
  const actual = await importActual<typeof import("./upstream")>();
  return { ...actual, fetchShortInterest: vi.fn(), fetchFinraShortVolume: vi.fn() };
});

import * as up from "./upstream";

const SI = {
  shares_short: 1, shares_short_prior: null, short_ratio: null,
  short_pct_float: null, short_pct_out: null, date_short_interest: null,
};
const finraOk = (): up.FinraShortVolume => ({
  date: up.finraDateCandidates()[0],
  map: new Map([["GME", { short_vol_pct: 42, total_volume: 100 }]]),
});

describe("getShortData — FINRA 실패 시 짧은 TTL (감사 A-5)", () => {
  beforeEach(() => {
    vi.resetModules(); // services.ts 모듈 레벨 캐시 초기화
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-15T14:00:00Z"));
    vi.mocked(up.fetchShortInterest).mockReset().mockResolvedValue(SI);
    vi.mocked(up.fetchFinraShortVolume).mockReset();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("FINRA 만 실패하면 daily:null 을 60초만 캐시하고, 이후 재조회로 채운다", async () => {
    const { getShortData } = await import("./services");
    vi.mocked(up.fetchFinraShortVolume)
      .mockRejectedValueOnce(new Error("finra down"))
      .mockResolvedValue(finraOk());

    const first = await getShortData("GME");
    expect(first.error).toBeNull();
    expect(first.daily).toBeNull();

    // 60초 TTL 만료 → stale-while-revalidate 로 백그라운드 갱신이 돌고, 곧 채워진다
    vi.setSystemTime(Date.now() + 61_000);
    await vi.waitFor(async () => {
      expect((await getShortData("GME")).daily).toEqual({ date: finraOk().date, short_vol_pct: 42 });
    });
  });

  it("FINRA 성공 시(종목이 맵에 없어도) 12시간 캐시 — 61초 뒤 업스트림 재호출 없음", async () => {
    const { getShortData } = await import("./services");
    vi.mocked(up.fetchFinraShortVolume).mockResolvedValue(finraOk());

    expect((await getShortData("ZZZZ")).daily).toBeNull();
    vi.setSystemTime(Date.now() + 61_000);
    await getShortData("ZZZZ");
    expect(up.fetchShortInterest).toHaveBeenCalledTimes(1);
  });
});
