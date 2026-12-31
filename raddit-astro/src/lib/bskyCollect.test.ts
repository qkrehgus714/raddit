import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSqlite } from "./db";
import { BskyStore } from "./bskyStore";
import { bskyEnabled, BSKY, loadSymbols, runBsky } from "./bskyCollect";

const T = Date.UTC(2026, 11, 31, 3);
class FakeSocket {
  static all: FakeSocket[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeSocket.all.push(this); }
  close() { if (!this.closed) { this.closed = true; this.onclose?.(); } }
  msg(atMs: number) { this.onmessage?.({ data: JSON.stringify({ did: "d", time_us: atMs * 1000, kind: "identity" }) }); }
}
const last = () => FakeSocket.all.at(-1)!;
let store: BskyStore, stop: () => void;
const start = (symbols = async () => new Set(["F"])) => {
  stop = runBsky({ store, symbols, open: (u) => new FakeSocket(u) as unknown as WebSocket });
};
beforeEach(() => { vi.useFakeTimers({ now: T }); FakeSocket.all = []; store = new BskyStore(new (loadSqlite()!.DatabaseSync)(":memory:")); });
afterEach(() => { stop?.(); vi.useRealTimers(); });

it("BSKY_COLLECT=1 일 때만 켜진다", () => {
  expect(bskyEnabled({})).toBe(false);
  expect(bskyEnabled({ BSKY_COLLECT: "0" })).toBe(false);
  expect(bskyEnabled({ BSKY_COLLECT: "1" })).toBe(true);
});

describe("runBsky", () => {
  it("처음에는 지금부터, 끊기면 마지막 수신 시각부터 다시 받는다", async () => {
    start(); await vi.advanceTimersByTimeAsync(0);
    expect(last().url).not.toContain("cursor");
    expect(last().url).toContain("app.bsky.feed.post");
    last().msg(T + 5000); last().close();
    await vi.advanceTimersByTimeAsync(BSKY.RETRY_MS);
    expect(FakeSocket.all).toHaveLength(2);
    expect(last().url).toContain(`cursor=${(T + 5000) * 1000}`);
  });
  it("저장해 둔 시각이 있으면 재시작 뒤 거기부터 받는다", async () => {
    store.apply({ kind: "other", us: (T - 60_000) * 1000, post: true }); store.flush();
    start(); await vi.advanceTimersByTimeAsync(0);
    expect(last().url).toContain(`cursor=${(T - 60_000) * 1000}`);
  });
  it("조용히 끊긴 연결은 60초 뒤 버리고 다시 잇는다", async () => {
    start(); await vi.advanceTimersByTimeAsync(0); last().msg(T);
    await vi.advanceTimersByTimeAsync(BSKY.SILENT_MS + 60_000);
    expect(FakeSocket.all[0].closed).toBe(true);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
  });
  it("연달아 실패하면 간격을 늘리고 다른 공식 서버로 바꾼다", async () => {
    start(); await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 4; i++) { last().close(); await vi.advanceTimersByTimeAsync(BSKY.RETRY_MAX_MS); }
    expect(new Set(FakeSocket.all.map(s => new URL(s.url).host)).size).toBe(2);
    const n = FakeSocket.all.length;
    last().close(); await vi.advanceTimersByTimeAsync(BSKY.RETRY_MS);
    expect(FakeSocket.all).toHaveLength(n); // 아직 기다리는 중
  });
  it("밀린 것을 받을 때는 한 번에 정해진 만큼만 받고 쉰다", async () => {
    store.apply({ kind: "other", us: (T - 3_600_000) * 1000, post: true }); store.flush();
    start(); await vi.advanceTimersByTimeAsync(0);
    const s = last();
    for (let i = 0; i < BSKY.BURST; i++) s.msg(T - 3_600_000 + i);
    expect(s.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(BSKY.BURST_REST_MS);
    expect(last()).not.toBe(s);
    expect(last().url).toContain(`cursor=${(T - 3_600_000 + BSKY.BURST - 1) * 1000}`);
  });
  it("실시간으로 받는 동안에는 많이 받아도 끊지 않는다", async () => {
    start(); await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < BSKY.BURST + 5; i++) last().msg(T);
    expect(last().closed).toBe(false);
  });
  it("1분마다 저장한다", async () => {
    start(); await vi.advanceTimersByTimeAsync(0); last().msg(T);
    await vi.advanceTimersByTimeAsync(BSKY.FLUSH_MS);
    expect(new BskyStore(store.db).cursor).toBe(T * 1000);
  });
  it("종목 명단을 못 받으면 연결하지 않고 다시 시도한다", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let fail = true;
    start(async () => { if (fail) throw new Error("x"); return new Set(["F"]); });
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.all).toHaveLength(0);
    fail = false; await vi.advanceTimersByTimeAsync(BSKY.SYMBOLS_RETRY_MS);
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe("loadSymbols — 상장 명단", () => {
  const got = async () => new Set(["F", "NVDA"]);
  const fail = async (): Promise<Set<string>> => { throw new Error("down"); };
  it("하루 안에는 저장해 둔 것을 쓰고, 지나면 새로 받는다", async () => {
    await loadSymbols(store, got);
    expect(await loadSymbols(store, fail)).toEqual(new Set(["F", "NVDA"]));
    vi.setSystemTime(T + 25 * 3_600_000);
    expect(await loadSymbols(store, async () => new Set(["A"]))).toEqual(new Set(["A"]));
  });
  it("새로 받지 못하면 지난 명단으로 버티고, 하나도 없으면 던진다", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(loadSymbols(store, fail)).rejects.toThrow("down");
    await loadSymbols(store, got);
    vi.setSystemTime(T + 25 * 3_600_000);
    expect(await loadSymbols(store, fail)).toEqual(new Set(["F", "NVDA"]));
  });
});
