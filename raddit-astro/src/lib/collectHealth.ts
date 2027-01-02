/**
 * 수집 상태 (#252) — 언급 이력과 레딧 게시물이 언제까지 들어왔는지. 오너 페이지 맨 위에 쓴다.
 * 읽기만 한다. 파일을 못 열거나 기록이 없으면 지연으로 본다 — 모르는 것을 정상처럼 보이지 않게.
 */
import { dirname, join } from "node:path";
import { openReadOnly } from "./db";
import { historyHealth } from "./historyHealth";
import { postsHealth, type PostsHealth } from "./postsHealth";
import { historyDb } from "./signals";

/** 수집기는 10분마다, 원천이 멈추면 최대 6시간마다 시도한다(collector.py MAX_WAIT). */
const ATTEMPT_LATE_SEC = 7 * 3600;

export interface CollectItem { key: "history" | "posts" | "collect"; /** epoch sec */ at: number | null; stale: boolean }

/** raddit-reddit/app.py 의 _db_path 와 같은 규칙. */
export function redditDbPath(): string {
  const web = process.env.RADDIT_DB_PATH?.trim();
  return process.env.REDDIT_DB_PATH?.trim() || (web ? join(dirname(web), "reddit.db") : "reddit.db");
}

/** latest: 가장 최근 글의 작성 시각 — 글이 지워져도 남는 meta.latest_post, 없으면(옛 DB) 저장된 글의 최댓값 */
function redditTimes(): { latest: number | null; success: number | null; attempt: number | null } | null {
  try {
    const db = openReadOnly(redditDbPath());
    if (db) {
      const meta = (k: string) => Number((db.prepare("SELECT value FROM meta WHERE key = ?").get(k) as { value: string } | undefined)?.value) || null;
      return {
        latest: meta("latest_post") ?? (db.prepare("SELECT MAX(created_utc) AS t FROM posts").get() as { t: number | null }).t,
        success: meta("last_success"), attempt: meta("last_attempt"),
      };
    }
  } catch (e) {
    console.warn("[owner] 레딧 수집 상태를 읽지 못했습니다:", e instanceof Error ? e.message : e);
  }
  return null;
}

/** /api/version 용. 레딧 DB 를 못 읽으면 null */
export function redditPostsHealth(nowMs = Date.now()): PostsHealth | null {
  const r = redditTimes();
  return r && postsHealth(r.latest, nowMs);
}

export function collectHealth(nowMs = Date.now()) {
  const h = historyHealth(historyDb(), nowMs), r = redditTimes();
  const posts = postsHealth(r?.latest, nowMs);
  const items: CollectItem[] = [
    { key: "history", at: h?.last_at ? Date.parse(h.last_at) / 1000 : null, stale: h?.stale ?? true },
    { key: "posts", at: r?.latest ?? null, stale: posts.stale },
    // 성공 기록은 빈 응답에도 남으므로 시각만 보여 주고, 판정은 글 시각을 따른다
    { key: "collect", at: r?.success ?? null, stale: posts.stale },
  ];
  return {
    stale: items.some(i => i.stale), items,
    /** 수집기는 살아서 시도하지만 받아오지 못하는 상태 — 원천 쪽 문제일 때 */
    retrying: posts.stale && r?.attempt != null && nowMs / 1000 - r.attempt < ATTEMPT_LATE_SEC,
  };
}
