/**
 * 수집 상태 (#252) — 언급 이력과 레딧 게시물이 언제까지 들어왔는지. 오너 페이지 맨 위에 쓴다.
 * 읽기만 한다. 파일을 못 열거나 기록이 없으면 지연으로 본다 — 모르는 것을 정상처럼 보이지 않게.
 */
import { dirname, join } from "node:path";
import { openReadOnly } from "./db";
import { historyHealth } from "./historyHealth";
import { historyDb } from "./signals";

/** 수집은 10분마다 돈다. */
const COLLECT_STALE_SEC = 3 * 3600;
/** 게시물은 1시간 남짓마다 올라오지만 원천(Arctic Shift)이 평소에도 7시간쯤 늦는다(2026-12 실측). */
const POSTS_STALE_SEC = 24 * 3600;

export interface CollectItem { key: "history" | "posts" | "collect"; /** epoch sec */ at: number | null; stale: boolean }

/** raddit-reddit/app.py 의 _db_path 와 같은 규칙. */
export function redditDbPath(): string {
  const web = process.env.RADDIT_DB_PATH?.trim();
  return process.env.REDDIT_DB_PATH?.trim() || (web ? join(dirname(web), "reddit.db") : "reddit.db");
}

function redditTimes(): { created: number | null; success: number | null; attempt: number | null } {
  try {
    const db = openReadOnly(redditDbPath());
    if (db) {
      const meta = (k: string) => Number((db.prepare("SELECT value FROM meta WHERE key = ?").get(k) as { value: string } | undefined)?.value) || null;
      return {
        created: (db.prepare("SELECT MAX(created_utc) AS t FROM posts").get() as { t: number | null }).t,
        success: meta("last_success"), attempt: meta("last_attempt"),
      };
    }
  } catch (e) {
    console.warn("[owner] 레딧 수집 상태를 읽지 못했습니다:", e instanceof Error ? e.message : e);
  }
  return { created: null, success: null, attempt: null };
}

export function collectHealth(nowMs = Date.now()) {
  const nowSec = Math.floor(nowMs / 1000);
  const late = (t: number | null, limit: number) => t == null || nowSec - t >= limit;
  const h = historyHealth(historyDb(), nowMs), r = redditTimes();
  const items: CollectItem[] = [
    { key: "history", at: h?.last_at ? Date.parse(h.last_at) / 1000 : null, stale: h?.stale ?? true },
    { key: "posts", at: r.created, stale: late(r.created, POSTS_STALE_SEC) },
    { key: "collect", at: r.success, stale: late(r.success, COLLECT_STALE_SEC) },
  ];
  return {
    stale: items.some(i => i.stale), items,
    /** 수집기는 살아서 시도하지만 받아오지 못하는 상태 — 원천 쪽 문제일 때 */
    retrying: items[2]!.stale && !late(r.attempt, COLLECT_STALE_SEC),
  };
}
