import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDb, getDb } from "./db";
import { saveMentionSnap } from "./history";
import { HISTORY_STALE_SEC, historyHealth } from "./historyHealth";

const T = Date.UTC(2026, 11, 24, 21, 0, 0) / 1000; // 12-25 06:00 KST

beforeEach(() => { process.env.RADDIT_DB_PATH = ":memory:"; closeDb(); });
afterEach(() => { closeDb(); delete process.env.RADDIT_DB_PATH; });

const seed = (ts: number) => saveMentionSnap(getDb()!, ts, [
  { rank: 1, ticker: "GME", mentions: 10, upvotes: 1, mentions_24h_ago: 5, rank_24h_ago: 2 },
]);

describe("historyHealth — 언급 이력이 멈췄는지", () => {
  it("마지막 기록 시각과 지난 분을 준다", () => {
    seed(T - 3600); seed(T);
    expect(historyHealth(getDb(), (T + 3900) * 1000))
      .toEqual({ last_at: "2026-12-24T21:00:00.000Z", lag_min: 65, stale: false });
  });

  it("기준 시간을 넘기면 stale", () => {
    seed(T);
    expect(historyHealth(getDb(), (T + HISTORY_STALE_SEC - 1) * 1000)?.stale).toBe(false);
    expect(historyHealth(getDb(), (T + HISTORY_STALE_SEC) * 1000)?.stale).toBe(true);
  });

  it("기록이 하나도 없으면 멈춘 것으로 본다", () => {
    expect(historyHealth(getDb(), T * 1000)).toEqual({ last_at: null, lag_min: null, stale: true });
  });

  it("DB 가 없거나 조회가 실패하면 null — 버전 응답까지 깨지지 않는다", () => {
    expect(historyHealth(null)).toBeNull();
    const db = getDb()!;
    db.exec("DROP TABLE mention_snap");
    expect(historyHealth(db)).toBeNull();
  });
});
