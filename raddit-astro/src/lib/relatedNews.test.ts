import { describe, expect, it } from "vitest";
import { companyNames, pickFiling, pickNews, RELATED } from "./relatedNews";
import { etDay } from "./tz";
import type { NewsItem } from "./upstream";

// 제목은 2026-12-24~31 급증 종목에 실제로 딸려 온 것이다
const AT = Date.parse("2026-12-30T14:00:00Z") / 1000;
const n = (title: string, relatedTickers: string[], h = -1, publisher = "GuruFocus.com"): NewsItem =>
  ({ title, relatedTickers, publisher, ts: AT + h * 3600, url: "https://finance.yahoo.com/x" });
const pick = (ticker: string, name: string, ...items: NewsItem[]) => pickNews(items, { ticker, names: [name], at: AT })?.title ?? null;

describe("관련 소식 고르기", () => {
  it("그 회사에 생긴 일을 전하는 기사를 출처·시각·링크와 함께 준다", () => {
    const r = pickNews([n("Tesla Faces Potential Recall of 3.7 Million Vehicles", ["TSLA"])], { ticker: "TSLA", names: ["Tesla, Inc."], at: AT });
    expect(r).toMatchObject({ kind: "news", source: "GuruFocus.com", ts: AT - 3600, url: "https://finance.yahoo.com/x" });
  });

  it("다른 회사 이야기는 종목 표시가 붙어 있어도 쓰지 않는다", () => {
    expect(pick("META", "Meta Platforms, Inc.", n("Polygon Tops $1 Trillion in Stablecoin Transfers, Raises Outlook", ["META"]))).toBeNull();
    expect(pick("NYT", "New York Times Company (The)", n("Meta AI Chief Apologizes Over Leaked Remarks", ["META", "NYT"]))).toBeNull();
  });

  it("이름만 같고 종목 표시가 없는 기사는 쓰지 않는다", () => {
    expect(pick("CVNA", "Carvana Co.", n("Carvana Music Festival Announces Lineup", []))).toBeNull();
  });

  it("단어와 겹치는 티커는 제목의 대문자 단어로 짝짓지 않는다", () => {
    expect(pick("IT", "Gartner, Inc.", n("IT Outage Hits Airlines, Shares Drop", ["IT"]))).toBeNull();
    expect(pick("IT", "Gartner, Inc.", n("Gartner Cuts Guidance", ["IT"]))).toBe("Gartner Cuts Guidance");
  });

  it("여러 종목 나열·시황 기사를 뺀다", () => {
    expect(pick("PLTR", "Palantir Technologies Inc.",
      n("Palantir Security Chief Posts Tips After Google Gemini AI Hack — CRWD, PANW, OKTA Inch Higher", ["CRWD", "OKTA", "PANW", "PLTR"]),
      n("Dell & 3 More Stocks Jump as Palantir Rises", ["DELL", "PLTR"]),
      n("Palantir Rises", ["A", "B", "C", "D", "E", "PLTR"]))).toBeNull();
  });

  it("투자 의견·권유 제목과 사건이 없는 제목을 뺀다", () => {
    expect(pick("PLTR", "Palantir Technologies Inc.",
      n("Michael Burry Just Shorted Palantir at $208. JPMorgan Sees $262. I’m Still Buying", ["PLTR"]),
      n("Should You Buy Palantir Before Earnings?", ["PLTR"]),
      n("Prediction: Palantir Will Announce a Split", ["PLTR"]),
      n("Palantir and the Shape of Things", ["PLTR"]),
      n("Palantir Falls More Steeply Than Broader Market", ["PLTR"], -1, "Zacks"))).toBeNull();
  });

  it("급증 시각에서 먼 기사를 빼고, 주 종목 기사와 가까운 기사를 먼저 쓴다", () => {
    const h = RELATED.BEFORE_SEC / 3600 + 1;
    expect(pick("TSLA", "Tesla, Inc.", n("Tesla Recalls Cars", ["TSLA"], -h), n("Tesla Recalls Cars", ["TSLA"], RELATED.AFTER_SEC / 3600 + 1))).toBeNull();
    expect(pick("TSLA", "Tesla, Inc.", n("Rivian Falls as Tesla Cuts Prices", ["RIVN", "TSLA"], 0), n("Tesla Recalls Trucks", ["TSLA"], -9), n("Tesla Recalls Cars", ["TSLA"], -3))).toBe("Tesla Recalls Cars");
  });

  it("https 가 아닌 주소는 링크로 쓰지 않는다", () => {
    expect(pick("TSLA", "Tesla, Inc.", { ...n("Tesla Recalls Cars", ["TSLA"]), url: "javascript:alert(1)" })).toBeNull();
  });

  it("회사 이름에서 법인 꼬리말과 잘린 낱말을 뗀다", () => {
    expect(companyNames("NYT", ["New York Times Company (The)"])).toEqual(["New York Times"]);
    expect(companyNames("HR", ["Healthcare Realty Trust Incorpo"])).toEqual(["Healthcare Realty"]);
    expect(companyNames("GOOG", ["Alphabet Inc."])).toEqual(["Google", "Alphabet"]);
  });
});

describe("SEC 공시 고르기", () => {
  const f = (form: string, date: string, items?: string) => ({ form, date, docDesc: null, url: "https://www.sec.gov/x", items });
  it("급증 앞뒤 날짜의 공시만, 뜻을 아는 항목과 함께 준다", () => {
    expect(pickFiling([f("8-K", "2026-12-29", "2.02,9.01"), f("8-K", "2026-12-20", "1.01")], AT, etDay))
      .toMatchObject({ kind: "filing", form: "8-K", date: "2026-12-29", item: "2.02", title: null, ts: null });
    expect(pickFiling([f("8-K", "2026-12-20")], AT, etDay)).toBeNull();
  });
  it("모르는 항목은 지어내지 않고, 내부자 거래 양식은 빼둔다", () => {
    expect(pickFiling([f("8-K", "2026-12-30", "9.01")], AT, etDay)?.item).toBeNull();
    expect(pickFiling([f("4", "2026-12-30")], AT, etDay)).toBeNull();
  });
});
