import { describe, expect, it } from "vitest";
import { latestReddit } from "./detailReddit";

const base = { ticker: "AVGO", K: 2, since: 100, est: null };

describe("latestReddit — 상세 '레딧 지금' 대체값 (B1)", () => {
  it("마지막 정시 스냅샷에 있으면 언급·평소·배수·순위를 준다", () => {
    const r = latestReddit({ ...base, t: [100, 3700], m: [10, 13], b: [60, 66.8], rank: 20 });
    expect(r).toEqual({ ts: 3700, m: 13, b: 66.8, ratio: (13 + 2) / (66.8 + 2), rank: 20 });
  });

  it("마지막 스냅샷에 없으면(목록에서 빠짐) null", () => {
    expect(latestReddit({ ...base, t: [100, 3700], m: [10, null], b: [60, null], rank: null })).toBeNull();
  });

  it("이력이 비면 null", () => {
    expect(latestReddit({ ...base, t: [], m: [], b: [], rank: null })).toBeNull();
  });

  it("순위가 없으면 rank=null 로 둔다", () => {
    expect(latestReddit({ ...base, t: [3700], m: [5], b: [1], rank: null })?.rank).toBeNull();
  });
});
