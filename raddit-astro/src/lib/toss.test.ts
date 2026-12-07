import { describe, expect, it, vi } from "vitest";
import { fetchTossOrderbooks, makeTossTokenSource, parseOrderbook } from "./toss";

describe("parseOrderbook", () => {
  it("최우선 호가와 잔량을 숫자로 낸다", () => {
    expect(parseOrderbook({
      result: {
        bids: [{ price: "310.2", volume: "40" }],
        asks: [{ price: "310.44", volume: "480" }],
      },
    })).toEqual({ bid: 310.2, ask: 310.44, bid_size: 40, ask_size: 480 });
  });

  // 토스는 호가 여러 단계를 줄 수 있다. 체결 모델은 최우선 호가만 쓴다.
  it("여러 단계가 오면 첫 단계만 쓴다", () => {
    expect(parseOrderbook({
      result: {
        bids: [{ price: "10", volume: "1" }, { price: "9.9", volume: "2" }],
        asks: [{ price: "10.1", volume: "3" }, { price: "10.2", volume: "4" }],
      },
    })).toEqual({ bid: 10, ask: 10.1, bid_size: 1, ask_size: 3 });
  });

  it("호가가 비어 있으면 전부 null", () => {
    expect(parseOrderbook({ result: { bids: [], asks: [] } }))
      .toEqual({ bid: null, ask: null, bid_size: null, ask_size: null });
  });

  it("result 자체가 없어도 던지지 않는다", () => {
    expect(parseOrderbook({}))
      .toEqual({ bid: null, ask: null, bid_size: null, ask_size: null });
  });

  // 야후와 같은 규칙 — 0 이하는 가격이 아니라 "값 없음"이다.
  it("0 이하 가격은 null 로 바꾼다", () => {
    expect(parseOrderbook({
      result: { bids: [{ price: "0", volume: "5" }], asks: [{ price: "-1", volume: "6" }] },
    })).toMatchObject({ bid: null, ask: null });
  });

  // 잔량 0 은 실재하는 상태다 — 가격과 달리 지운다.
  it("잔량 0 은 0 그대로 싣는다", () => {
    expect(parseOrderbook({
      result: { bids: [{ price: "10", volume: "0" }], asks: [{ price: "11", volume: "0" }] },
    })).toMatchObject({ bid_size: 0, ask_size: 0 });
  });

  it("숫자로 못 읽는 값은 null", () => {
    expect(parseOrderbook({
      result: { bids: [{ price: "N/A", volume: "x" }], asks: [{}] },
    })).toEqual({ bid: null, ask: null, bid_size: null, ask_size: null });
  });
});

describe("makeTossTokenSource", () => {
  const creds = { clientId: "cid", clientSecret: "csec" };
  const tokenRes = (token: string, expiresIn = 86399) => new Response(
    JSON.stringify({ access_token: token, token_type: "Bearer", expires_in: expiresIn }),
    { status: 200 },
  );

  it("client_credentials 를 form-urlencoded 로 보낸다", async () => {
    const fetchFn = vi.fn().mockResolvedValue(tokenRes("T1"));
    const token = await makeTossTokenSource(creds, { fetch: fetchFn, now: () => 0 })();

    expect(token).toBe("T1");
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("https://openapi.tossinvest.com/oauth2/token");
    expect(init.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      grant_type: "client_credentials", client_id: "cid", client_secret: "csec",
    });
  });

  it("유효기간 안에서는 토큰을 재사용한다 (24시간짜리를 매시간 새로 받지 않는다)", async () => {
    const fetchFn = vi.fn().mockResolvedValue(tokenRes("T1"));
    let now = 0;
    const source = makeTossTokenSource(creds, { fetch: fetchFn, now: () => now });

    await source();
    now = 3_600_000; // 1시간 뒤
    expect(await source()).toBe("T1");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("만료가 가까우면 새로 받는다", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(tokenRes("T1", 100))
      .mockResolvedValueOnce(tokenRes("T2", 100));
    let now = 0;
    const source = makeTossTokenSource(creds, { fetch: fetchFn, now: () => now });

    await source();
    now = 95_000;
    expect(await source()).toBe("T2");
  });

  it("expires_in 이 없으면 매번 새로 받지 않고 기본 30분 동안 재사용한다 (감사 C-10)", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "T1" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "T2" }), { status: 200 }));
    let now = 0;
    const source = makeTossTokenSource(creds, { fetch: fetchFn, now: () => now });

    expect(await source()).toBe("T1");
    now = 10 * 60_000;
    expect(await source()).toBe("T1");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now = 30 * 60_000;
    expect(await source()).toBe("T2");
  });

  it("발급 실패는 null 을 내고 다음 호출에서 다시 시도한다", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 403 }))
      .mockResolvedValueOnce(tokenRes("T1"));
    const source = makeTossTokenSource(creds, { fetch: fetchFn, now: () => 0 });

    expect(await source()).toBeNull();
    expect(await source()).toBe("T1");
  });
});

describe("fetchTossOrderbooks", () => {
  const ok = (bid: number, ask: number) => new Response(JSON.stringify({
    result: { bids: [{ price: String(bid), volume: "1" }], asks: [{ price: String(ask), volume: "2" }] },
  }), { status: 200 });

  const deps = (fetchFn: any, token: string | null = "T1") =>
    ({ fetch: fetchFn, token: async () => token, sleep: async () => {} });

  it("티커마다 한 건씩 조회해 Map 으로 낸다", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(ok(1, 2))
      .mockResolvedValueOnce(ok(3, 4));
    const out = await fetchTossOrderbooks(["AAPL", "MSFT"], deps(fetchFn));

    expect(out.get("AAPL")).toMatchObject({ bid: 1, ask: 2 });
    expect(out.get("MSFT")).toMatchObject({ bid: 3, ask: 4 });
    expect(fetchFn.mock.calls[0][0]).toContain("/api/v1/orderbook?symbol=AAPL");
    expect(fetchFn.mock.calls[0][1].headers.Authorization).toBe("Bearer T1");
  });

  // stock-not-found(404) 종목 하나가 나머지 199 종목 수집을 막으면 안 된다.
  it("한 종목이 실패해도 나머지는 수집한다", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "stock-not-found" } }), { status: 404 }))
      .mockResolvedValueOnce(ok(3, 4));
    const out = await fetchTossOrderbooks(["GOAT", "MSFT"], deps(fetchFn));

    expect(out.has("GOAT")).toBe(false);
    expect(out.get("MSFT")).toMatchObject({ bid: 3, ask: 4 });
  });

  it("네트워크 예외도 그 종목만 건너뛴다", async () => {
    const fetchFn = vi.fn()
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(ok(3, 4));
    const out = await fetchTossOrderbooks(["AAPL", "MSFT"], deps(fetchFn));

    expect(out.size).toBe(1);
    expect(out.get("MSFT")).toMatchObject({ bid: 3, ask: 4 });
  });

  it("토큰이 없으면 호출하지 않고 빈 Map (다음 주기에 재시도)", async () => {
    const fetchFn = vi.fn();
    const out = await fetchTossOrderbooks(["AAPL"], deps(fetchFn, null));

    expect(out.size).toBe(0);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("티커가 없으면 토큰도 받지 않는다", async () => {
    const token = vi.fn();
    const out = await fetchTossOrderbooks([], { fetch: vi.fn(), token, sleep: async () => {} });

    expect(out.size).toBe(0);
    expect(token).not.toHaveBeenCalled();
  });

  // MARKET_DATA 는 15 TPS. 200 종목을 한꺼번에 쏘면 429 가 난다.
  it("호출 사이에 레이트리밋 간격을 둔다", async () => {
    const fetchFn = vi.fn().mockResolvedValue(ok(1, 2));
    const sleep = vi.fn().mockResolvedValue(undefined);
    await fetchTossOrderbooks(["A", "B", "C"], { fetch: fetchFn, token: async () => "T1", sleep });

    expect(sleep).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls[0][0]).toBeGreaterThanOrEqual(1000 / 15);
  });

  it("429 를 만나면 남은 종목도 포기하지 않는다", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 429, headers: { "retry-after": "1" } }))
      .mockResolvedValueOnce(ok(3, 4));
    const out = await fetchTossOrderbooks(["AAPL", "MSFT"], deps(fetchFn));

    expect(out.get("MSFT")).toMatchObject({ bid: 3, ask: 4 });
  });
});
