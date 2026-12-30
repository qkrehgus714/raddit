/**
 * 방문 통계·의견 읽기 (visits.ts·feedback.ts 가 남긴 것) — 집계 SQL 은 여기 한 곳에만 둔다.
 * 오너 페이지(/owner)와 scripts/visit-stats.mjs 가 같이 써서 두 곳의 숫자가 어긋나지 않는다.
 *
 * 다른 파일을 import 하지 않는다 — 이 파일 하나를 표준입력으로 서버에 보내도 돌아야 한다(사용법은 스크립트 머리말).
 * 순방문자는 그날 안에서만 묶이므로(소금이 매일 바뀜) 여러 날 합계는 "일별 순방문자의 합"이다. 날짜는 UTC.
 *
 * @typedef {import("node:sqlite").DatabaseSync} Db
 * @typedef {{ views: number, visitors: number }} Count
 * @typedef {{ id: number, ts: number, kind: string, message: string, email: string | null, screen: string | null, lang: string | null, device: string | null, test: number }} FeedbackRow
 */

/** 배포 확인용으로 남긴 의견 — "[test #240] …" 처럼 시작한다. */
const IS_TEST = "message LIKE '[test #%'";

/** 오늘을 포함해 days 일 전부터의 첫날 (UTC). @param {number} days @param {number} now ms */
export const sinceDay = (days, now) => new Date(now - (days - 1) * 86_400_000).toISOString().slice(0, 10);

/** @param {Db} db @param {string} table @param {string} [col] */
const has = (db, table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some(c => !col || c.name === col);

/** 방문 집계가 배포된 DB 인가. @param {Db} db */
export const hasVisits = (db) => has(db, "page_view");

/**
 * 조회가 있던 날만, 최근 날부터.
 * @param {Db} db @param {number} days @param {number} [now]
 * @returns {Array<{ day: string } & Count>}
 */
export function dailyVisits(db, days, now = Date.now()) {
  return /** @type {any} */ (db.prepare(`SELECT day, COUNT(*) AS views, COUNT(DISTINCT visitor) AS visitors
    FROM page_view WHERE day >= ? GROUP BY day ORDER BY day DESC`).all(sinceDay(days, now)));
}

/**
 * 최근 days 일의 합. @param {Array<{ day: string } & Count>} daily @param {number} days @param {number} [now]
 * @returns {{ days: number } & Count}
 */
export function sumDays(daily, days, now = Date.now()) {
  const since = sinceDay(days, now);
  const rows = daily.filter(d => d.day >= since);
  return { days, views: rows.reduce((a, d) => a + d.views, 0), visitors: rows.reduce((a, d) => a + d.visitors, 0) };
}

/**
 * 기간 안의 출처·화면·동작별 집계.
 * @param {Db} db @param {{ days: number, top?: number, now?: number }} o
 */
export function breakdown(db, { days, top = 10, now = Date.now() }) {
  const since = sinceDay(days, now);
  // 순방문자는 (날짜, 해시) 쌍으로 센다 — 해시는 날짜를 넘으면 의미가 없다
  /** @param {string} col @param {string} label @returns {any[]} */
  const grouped = (col, label) => db.prepare(`
    SELECT COALESCE(${col}, '(none)') AS ${label}, COUNT(*) AS views, COUNT(DISTINCT day || visitor) AS visitors
    FROM page_view WHERE day >= ? GROUP BY 1 ORDER BY views DESC, 1 LIMIT ?`).all(since, top);
  /** @param {string} expr @param {string} label @param {string} where @returns {any[]} */
  const events = (expr, label, where) => has(db, "ui_event") ? db.prepare(`
    SELECT ${expr} AS ${label}, COUNT(*) AS views, COUNT(DISTINCT day || visitor) AS visitors
    FROM ui_event WHERE day >= ? AND ${where} GROUP BY 1 ORDER BY views DESC, 1 LIMIT ?`).all(since, top) : [];
  return {
    utm: /** @type {Array<{ source: string } & Count>} */ (grouped("utm_source", "source")),
    referrers: /** @type {Array<{ host: string } & Count>} */ (grouped("ref_host", "host")),
    pages: /** @type {Array<{ path: string } & Count>} */ (grouped("path", "path")),
    langs: /** @type {Array<{ lang: string } & Count>} */ (has(db, "page_view", "lang") ? grouped("lang", "lang") : []),
    devices: /** @type {Array<{ device: string } & Count>} */ (has(db, "page_view", "device") ? grouped("device", "device") : []),
    tickers: /** @type {Array<{ ticker: string } & Count>} */ (events("value", "ticker", "name = 'ticker_open'")),
    actions: /** @type {Array<{ action: string } & Count>} */ (events("name || ' ' || value", "action", "name <> 'ticker_open'")),
  };
}

/**
 * 최근 의견, 최신순. kind: 없으면 전부, "real" 은 시험 제외, "test" 는 시험만, 그 밖은 그 종류(시험 제외).
 * @param {Db} db @param {{ limit: number, kind?: string }} o @returns {FeedbackRow[]}
 */
export function recentFeedback(db, { limit, kind }) {
  if (!has(db, "feedback")) return [];
  const where = !kind ? "1" : kind === "test" ? IS_TEST : kind === "real" ? `NOT (${IS_TEST})` : `NOT (${IS_TEST}) AND kind = ?`;
  const args = kind && kind !== "test" && kind !== "real" ? [kind, limit] : [limit];
  return /** @type {any} */ (db.prepare(`SELECT id, ts, kind, message, email, screen, lang, device, (${IS_TEST}) AS test
    FROM feedback WHERE ${where} ORDER BY id DESC LIMIT ?`).all(...args));
}

/** 종류별 의견 수. 시험 의견은 test 로 따로 센다. @param {Db} db @returns {Record<string, number>} */
export function feedbackCounts(db) {
  if (!has(db, "feedback")) return {};
  const rows = db.prepare(`SELECT CASE WHEN ${IS_TEST} THEN 'test' ELSE kind END AS k, COUNT(*) AS n FROM feedback GROUP BY 1`).all();
  return Object.fromEntries(rows.map(r => [String(r.k), Number(r.n)]));
}

/** 명령줄 (scripts/visit-stats.mjs). @param {string[]} args */
export async function main(args) {
  const usage = "사용: node scripts/visit-stats.mjs <raddit.db> [--days 14] [--top 10] [--feedback 20] [--json]";
  /** @param {string} k @param {number} d */
  const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? Number(args[i + 1]) : d; };
  const valued = new Set(["--days", "--top", "--feedback"]);
  const path = args.find((a, i) => !a.startsWith("--") && !valued.has(args[i - 1] ?? "") && a !== "-");
  if (!path) { console.error(usage); process.exit(2); }
  const days = opt("days", 14), now = Date.now();

  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  if (!hasVisits(db)) { console.error("page_view 테이블이 없습니다 — 방문 집계가 아직 배포되지 않은 DB 입니다."); process.exit(1); }

  const report = {
    since: sinceDay(days, now),
    daily: dailyVisits(db, days, now),
    ...breakdown(db, { days, top: opt("top", 10), now }),
    feedback: recentFeedback(db, { limit: opt("feedback", 20) }),
  };
  if (args.includes("--json")) { console.log(JSON.stringify(report, null, 2)); return; }

  /** @param {string} title @param {any[]} rows @param {string} key */
  const table = (title, rows, key) => {
    console.log(`\n## ${title}`);
    if (!rows.length) { console.log("  (없음)"); return; }
    const w = Math.max(...rows.map(r => String(r[key]).length), key.length);
    console.log(`  ${key.padEnd(w)}  ${"views".padStart(6)}  ${"visitors".padStart(8)}`);
    for (const r of rows) console.log(`  ${String(r[key]).padEnd(w)}  ${String(r.views).padStart(6)}  ${String(r.visitors).padStart(8)}`);
  };
  console.log(`raddit 방문 집계 — ${report.since} 부터 (UTC, ${days}일)`);
  table("일별", report.daily, "day");
  table("utm_source", report.utm, "source");
  table("외부 리퍼러", report.referrers, "host");
  table("페이지", report.pages, "path");
  table("화면 언어", report.langs, "lang");
  table("기기", report.devices, "device");
  table("많이 연 종목", report.tickers, "ticker");
  table("주요 동작 (탭·차트 기간·공유)", report.actions, "action");
  console.log("\n## 최근 의견 (기간과 무관하게 최신순)");
  if (!report.feedback.length) console.log("  (없음)");
  for (const f of report.feedback) {
    const at = new Date(f.ts * 1000).toISOString().slice(0, 16).replace("T", " ");
    console.log(`  #${f.id} ${at} UTC [${f.kind}] ${[f.screen, f.lang, f.device, f.email].filter(Boolean).join(" · ")}`);
    console.log(`    ${f.message.replace(/\n/g, "\n    ")}`);
  }
}
