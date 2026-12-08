import { describe, expect, it } from "vitest";
import { attachThemes, type MentionItem } from "./upstream";

const tag = (ticker: string) => {
  const it = { ticker } as MentionItem;
  attachThemes([it]);
  return it.themes;
};

describe("테마 매핑 (감사 C-4)", () => {
  it("WBTC·PAXG 는 스테이블코인이 아니다 (BTC 래핑·금 연동 토큰)", () => {
    expect(tag("WBTC-USD")).not.toContain("스테이블코인");
    expect(tag("PAXG-USD")).not.toContain("스테이블코인");
    expect(tag("WBTC-USD")).toEqual(["래핑·실물연동 토큰"]);
    expect(tag("PAXG-USD")).toEqual(["래핑·실물연동 토큰"]);
  });

  it("달러 연동 스테이블코인은 그대로", () => {
    for (const t of ["USDT", "USDC", "DAI"]) expect(tag(`${t}-USD`)).toEqual(["스테이블코인"]);
  });

  it("LOT(로터스 테크놀로지)는 중국 전기차라 두 테마 모두 맞다 — 중복 아님", () => {
    expect(tag("LOT")).toEqual(["전기차/배터리", "중국기업"]);
  });

  it("한 테마 목록 안에 같은 티커가 두 번 들어 있지 않다", () => {
    expect(tag("NVDA")).toEqual([...new Set(tag("NVDA"))]);
  });
});
