#!/usr/bin/env node
/**
 * 방문 집계 읽기 (raddit-astro/src/lib/visits.ts 가 page_view 에 남긴 것).
 *
 * 출력: 일별 조회수·순방문자, utm_source 별, 외부 리퍼러 호스트별, 페이지별 상위.
 * 순방문자는 그날 안에서만 묶이므로(소금이 매일 바뀜) 여러 날 합계는 "일별 순방문자의 합"이다.
 *
 * 사용: node scripts/visit-stats.mjs <raddit.db> [--days 14] [--top 10] [--json]
 * 서버에 배포하지 않고 실행 (DB 경로는 /etc/raddit/<env>.env 의 RADDIT_DB_PATH):
 *   ssh <server> 'sudo -u raddit node --input-type=module - /var/lib/raddit/prod/raddit.db' < scripts/visit-stats.mjs
 * DB 는 읽기 전용으로 연다.
 */
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? Number(args[i + 1]) : d; };
const valued = new Set(["--days", "--top"]);
const path = args.find((a, i) => !a.startsWith("--") && !valued.has(args[i - 1]) && a !== "-");
if (!path) { console.error("사용: node scripts/visit-stats.mjs <raddit.db> [--days 14] [--top 10] [--json]"); process.exit(2); }
const days = opt("days", 14), top = opt("top", 10), json = args.includes("--json");

const db = new DatabaseSync(path, { readOnly: true });
const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'page_view'").get();
if (!has) { console.error("page_view 테이블이 없습니다 — 방문 집계가 아직 배포되지 않은 DB 입니다."); process.exit(1); }

const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
// 순방문자는 (날짜, 해시) 쌍으로 센다 — 해시는 날짜를 넘으면 의미가 없다
const grouped = (col, label) => db.prepare(`
  SELECT COALESCE(${col}, '(none)') AS ${label}, COUNT(*) AS views, COUNT(DISTINCT day || visitor) AS visitors
  FROM page_view WHERE day >= ? GROUP BY 1 ORDER BY views DESC, 1 LIMIT ?`).all(since, top);

const report = {
  since,
  daily: db.prepare(`SELECT day, COUNT(*) AS views, COUNT(DISTINCT visitor) AS visitors
    FROM page_view WHERE day >= ? GROUP BY day ORDER BY day DESC`).all(since),
  utm: grouped("utm_source", "source"),
  referrers: grouped("ref_host", "host"),
  pages: grouped("path", "path"),
};

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const table = (title, rows, key) => {
    console.log(`\n## ${title}`);
    if (!rows.length) { console.log("  (없음)"); return; }
    const w = Math.max(...rows.map(r => String(r[key]).length), key.length);
    console.log(`  ${key.padEnd(w)}  ${"views".padStart(6)}  ${"visitors".padStart(8)}`);
    for (const r of rows) console.log(`  ${String(r[key]).padEnd(w)}  ${String(r.views).padStart(6)}  ${String(r.visitors).padStart(8)}`);
  };
  console.log(`raddit 방문 집계 — ${since} 부터 (UTC, ${days}일)`);
  table("일별", report.daily, "day");
  table("utm_source", report.utm, "source");
  table("외부 리퍼러", report.referrers, "host");
  table("페이지", report.pages, "path");
}
