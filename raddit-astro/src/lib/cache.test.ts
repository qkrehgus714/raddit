import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TtlCache } from "./cache";

const fail = () => Promise.reject(new Error("upstream down"));

describe("TtlCache stale-if-error 상한 (감사 A-4)", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
  afterEach(() => { vi.useRealTimers(); });

  // ttl 1초, stale 1초 → staleUntil = 2초, 오류 시 상한 = staleUntil + 1시간
  const make = () => new TtlCache<string>(1000, 1000);

  it("stale 구간이 끝난 뒤라도 상한(staleUntil + 1h) 안이면 갱신 실패 시 옛 값을 반환", async () => {
    const c = make();
    await c.getOrCompute("k", async () => "v1");
    vi.setSystemTime(2000 + 3600_000 - 1);
    await expect(c.getOrCompute("k", fail)).resolves.toBe("v1");
  });

  it("상한을 넘기면 옛 값 대신 에러를 던진다", async () => {
    const c = make();
    await c.getOrCompute("k", async () => "v1");
    vi.setSystemTime(2000 + 3600_000 + 1);
    await expect(c.getOrCompute("k", fail)).rejects.toThrow("upstream down");
  });

  it("상한을 넘겨도 갱신이 성공하면 새 값", async () => {
    const c = make();
    await c.getOrCompute("k", async () => "v1");
    vi.setSystemTime(10 * 3600_000);
    await expect(c.getOrCompute("k", async () => "v2")).resolves.toBe("v2");
  });
});
