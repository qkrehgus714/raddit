import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyInsiderText, fetchInsider, parseInsider } from "./upstream";

// Yahoo v10 quoteSummary(insiderTransactions, netSharePurchaseActivity) 응답 축약 헬퍼
const yahooRes = (result: any) => ({ quoteSummary: { result: [result] } });

const tx = (filerName: string, date: number, extra: any = {}) => ({
  filerName,
  filerRelation: extra.relation ?? "Officer",
  transactionText: extra.text ?? "Sale at price 1.00 per share.",
  shares: extra.shares != null ? { raw: extra.shares } : undefined,
  value: extra.value != null ? { raw: extra.value } : undefined,
  startDate: { raw: date },
});

describe("parseInsider", () => {
  it("정상 응답 — 6개월 요약(비율 % 환산) + 최근 거래", () => {
    const res = parseInsider(yahooRes({
      netSharePurchaseActivity: {
        period: "6m",
        buyInfoCount: { raw: 4 },
        buyInfoShares: { raw: 189_000 },
        sellInfoCount: { raw: 6 },
        sellInfoShares: { raw: 2_689_000 },
        netInfoShares: { raw: -2_500_000 },
        netPercentInsiderShares: { raw: -0.0321 },
        totalInsiderShares: { raw: 12_000_000 },
      },
      insiderTransactions: {
        transactions: [
          tx("Jane CFO", 1_749_000_000, { shares: 2605, value: 1_047_731, text: "Sale at price 402.20 per share." }),
        ],
      },
    }));
    expect(res.activity).toEqual({
      period: "6m",
      buy_count: 4,
      buy_shares: 189_000,
      sell_count: 6,
      sell_shares: 2_689_000,
      net_shares: -2_500_000,
      net_pct_shares: -3.21,
      total_insider_shares: 12_000_000,
    });
    expect(res.transactions).toEqual([{
      filer_name: "Jane CFO",
      relation: "Officer",
      text: "Sale at price 402.20 per share.",
      shares: 2605,
      value: 1_047_731,
      date: 1_749_000_000,
      kind: "sale",
    }]);
  });

  it("거래 5건 초과 — 최신순 정렬 후 5건으로 자름", () => {
    const transactions = Array.from({ length: 7 }, (_, i) => tx(`Filer${i}`, 1000 + i, { shares: i }));
    const res = parseInsider(yahooRes({ insiderTransactions: { transactions } }));
    expect(res.transactions).toHaveLength(5);
    expect(res.transactions.map(t => t.date)).toEqual([1006, 1005, 1004, 1003, 1002]);
  });

  it("결손 필드 — netSharePurchaseActivity 없으면 activity null, transactions 없으면 빈 배열", () => {
    expect(parseInsider(yahooRes({}))).toEqual({ activity: null, transactions: [] });
    expect(parseInsider(yahooRes({ insiderTransactions: {} }))).toEqual({ activity: null, transactions: [] });
    // transactions 가 배열이 아닌 이상 응답도 throw 없이 빈 목록
    expect(parseInsider(yahooRes({ insiderTransactions: { transactions: {} } }))).toEqual({ activity: null, transactions: [] });
  });

  it("거래 개별 필드 결손 허용 (페니주식 — shares/value 없음)", () => {
    const res = parseInsider(yahooRes({
      insiderTransactions: { transactions: [{ filerName: "John Doe", startDate: { raw: 100 } }] },
    }));
    expect(res.transactions).toEqual([{
      filer_name: "John Doe", relation: null, text: null, shares: null, value: null, date: 100, kind: "other",
    }]);
  });

  it("빈 응답·result 없음 — 전 필드 null/빈배열", () => {
    for (const raw of [null, {}, { quoteSummary: { result: [] } }]) {
      expect(parseInsider(raw)).toEqual({ activity: null, transactions: [] });
    }
  });
});

describe("classifyInsiderText", () => {
  // 실제 Yahoo transactionText 표본(2026-12 TSLA·OPEN 응답)에서 추린 문구
  it.each([
    ["Sale at price 364.72 per share.", "sale"],
    ["Purchase at price 1.17 - 1.25 per share.", "purchase"],
    ["Conversion of Exercise of derivative security at price 23.34 per share.", "exercise"],
    ["Stock Award(Grant) at price 0.00 per share.", "award"],
    ["Stock Gift at price 0.00 per share.", "gift"],
    ["", "other"],
    [null, "other"],
  ] as const)("%s → %s", (text, kind) => {
    expect(classifyInsiderText(text)).toBe(kind);
  });
});

/**
 * fc.yahoo.com(쿠키) → getcrumb → quoteSummary 순서 스텁. statuses[n] 은 n 번째 quoteSummary 응답 코드.
 * getcrumb 는 부를 때마다 crumb1, crumb2… 를 돌려주고, quoteSummary 가 받은 crumb 를 기록한다.
 */
let crumbs = 0; // 모듈 레벨 — upstream 의 crumb 캐시가 테스트 사이에 남으므로 값이 겹치지 않게
function stubYahoo(statuses: number[], body: any = { quoteSummary: { result: [{}] } }) {
  let calls = 0;
  const usedCrumbs: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("fc.yahoo.com")) return new Response("", { headers: { "set-cookie": "A1=x; Path=/" } });
    if (url.includes("getcrumb")) return new Response(`crumb${++crumbs}`);
    usedCrumbs.push(new URL(url).searchParams.get("crumb") ?? "");
    const status = statuses[calls++] ?? 200;
    return status === 200 ? new Response(JSON.stringify(body)) : new Response("", { status });
  });
  return Object.assign(() => calls, { usedCrumbs });
}

describe("fetchInsider", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("200 — 응답을 파싱해 돌려준다", async () => {
    stubYahoo([200], {
      quoteSummary: { result: [{ insiderTransactions: { transactions: [tx("Jane", 100, { shares: 10 })] } }] },
    });
    const r = await fetchInsider("TSLA");
    expect(r.transactions).toHaveLength(1);
    expect(r.transactions[0]).toMatchObject({ filer_name: "Jane", shares: 10, kind: "sale" });
  });

  it("404(ETF·미지원 종목) — 실패가 아니라 데이터 없음", async () => {
    stubYahoo([404]);
    await expect(fetchInsider("SPY")).resolves.toEqual({ activity: null, transactions: [] });
  });

  it("401 — crumb 재발급 후 1회만 재시도", async () => {
    const calls = stubYahoo([401, 200]);
    await expect(fetchInsider("TSLA")).resolves.toEqual({ activity: null, transactions: [] });
    expect(calls()).toBe(2);
    // 재시도는 새로 발급한 crumb 로 — 같은 crumb 로 다시 부르면 인증 재발급이 빠진 것
    expect(calls.usedCrumbs[1]).not.toBe(calls.usedCrumbs[0]);
  });

  it("403 이 재시도 뒤에도 이어지면 throw — 무한 재시도 없음", async () => {
    const calls = stubYahoo([403, 403]);
    await expect(fetchInsider("TSLA")).rejects.toThrow("403");
    expect(calls()).toBe(2);
  });

  it("5xx — throw (서비스 계층이 error 로 격리)", async () => {
    stubYahoo([503]);
    await expect(fetchInsider("TSLA")).rejects.toThrow("503");
  });
});
