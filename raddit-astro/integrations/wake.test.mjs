import { describe, expect, it, vi } from "vitest";
import { wake, wakeUrl } from "./wake.mjs";

const quiet = { sleep: async () => {}, warn: () => {} };

describe("wake — 기동 직후 자기 요청으로 백그라운드 수집을 켠다", () => {
  it("응답을 받으면 한 번으로 끝난다", async () => {
    const get = vi.fn(async () => ({ ok: true, status: 200 }));
    expect(await wake("http://x/", { get, ...quiet })).toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("서버가 아직 안 떴으면 다시 시도한다", async () => {
    const get = vi.fn()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValue({ ok: true, status: 200 });
    expect(await wake("http://x/", { get, ...quiet })).toBe(true);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("끝내 실패해도 던지지 않고 경고를 남긴다", async () => {
    const warn = vi.fn();
    const get = async () => { throw new Error("ECONNREFUSED"); };
    expect(await wake("http://x/", { get, tries: 3, sleep: async () => {}, warn })).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("주소는 서버가 듣는 HOST·PORT 를 따르고, 전체 주소 바인딩은 루프백으로 바꾼다", () => {
    expect(wakeUrl({ HOST: "127.0.0.1", PORT: "4321" })).toBe("http://127.0.0.1:4321/api/version");
    expect(wakeUrl({ HOST: "0.0.0.0", PORT: "80" })).toBe("http://127.0.0.1:80/api/version");
    expect(wakeUrl({ HOST: "::", PORT: "80" })).toBe("http://127.0.0.1:80/api/version");
    expect(wakeUrl({})).toBe("http://localhost:4321/api/version");
  });
});
