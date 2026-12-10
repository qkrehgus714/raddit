import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 업스트림만 가짜로 바꾸고 services.ts 의 캐시 로직은 실제 코드로 돈다.
vi.mock("./upstream", async (importActual) => {
  const actual = await importActual<typeof import("./upstream")>();
  return { ...actual, fetchInsider: vi.fn() };
});

import * as up from "./upstream";

const OK: up.InsiderData = {
  activity: null,
  transactions: [{ filer_name: "A", relation: null, text: "Sale at price 1.00 per share.", shares: 1, value: 1, date: 1, kind: "sale" }],
};

describe("getInsiderData — 업스트림 실패가 직전 성공값을 덮지 않는다", () => {
  beforeEach(() => {
    vi.resetModules(); // services.ts 모듈 레벨 캐시 초기화
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
    vi.mocked(up.fetchInsider).mockReset();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("12시간 뒤 갱신이 실패하면 직전 성공 데이터를 그대로 보여주고 곧 재시도한다", async () => {
    const { getInsiderData } = await import("./services");
    vi.mocked(up.fetchInsider)
      .mockResolvedValueOnce(OK)
      .mockRejectedValueOnce(new Error("Yahoo quoteSummary 응답 503"))
      .mockResolvedValue({ activity: null, transactions: [] });

    expect((await getInsiderData("TSLA")).transactions).toHaveLength(1);

    // 성공 TTL(12h)·stale 구간(1h)을 모두 넘긴 뒤 — 갱신 실패
    vi.setSystemTime(new Date("2026-12-10T13:30:00Z"));
    const second = await getInsiderData("TSLA");
    expect(second.error).toBeNull();
    expect(second.transactions).toHaveLength(1);

    // 실패 뒤 대체값은 짧게(60초) 캐시 — 2분 뒤엔 다시 업스트림을 부른다
    vi.setSystemTime(new Date("2026-12-10T13:32:00Z"));
    await getInsiderData("TSLA");
    await vi.waitFor(() => expect(up.fetchInsider).toHaveBeenCalledTimes(3));
  });

  it("직전 성공값이 없으면 error 를 담아 돌려준다", async () => {
    const { getInsiderData } = await import("./services");
    vi.mocked(up.fetchInsider).mockRejectedValueOnce(new Error("Yahoo quoteSummary 응답 503"));
    const r = await getInsiderData("TSLA");
    expect(r.error).toContain("503");
    expect(r.transactions).toEqual([]);
  });
});
