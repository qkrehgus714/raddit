/** 언급 이력이 멈췄는지 (#246) — /api/version 이 함께 내보낸다. 읽기만 한다. */
import type { DatabaseSync } from "node:sqlite";

/** 1시간마다 쌓이므로 정상 지연은 1시간 남짓이다. 두 칸 넘게 비면 멈춘 것으로 본다. */
export const HISTORY_STALE_SEC = 3 * 3600;

export interface HistoryHealth {
  /** 마지막 기록의 정시 (ISO, UTC) */
  last_at: string | null;
  lag_min: number | null;
  stale: boolean;
}

export function historyHealth(db: DatabaseSync | null, nowMs: number = Date.now()): HistoryHealth | null {
  if (!db) return null;
  try {
    const ts = (db.prepare("SELECT MAX(ts) AS ts FROM mention_snap").get() as { ts: number | null }).ts;
    if (ts == null) return { last_at: null, lag_min: null, stale: true };
    const lag = Math.floor(nowMs / 1000) - ts;
    return { last_at: new Date(ts * 1000).toISOString(), lag_min: Math.floor(lag / 60), stale: lag >= HISTORY_STALE_SEC };
  } catch {
    return null; // 버전 표시까지 깨뜨리지 않는다
  }
}
