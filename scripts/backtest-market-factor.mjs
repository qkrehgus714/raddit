#!/usr/bin/env node
/**
 * 시장 보정 평소(B2) 전·후 비교 백테스트 — 요일별 신호 수.
 *
 * 프레임(정시 스냅샷)마다
 *   전: judgeSurge(M, B)            B = 7일 평균(스냅샷 48개 미만이면 24시간 전 값)
 *   후: judgeSurge(M, B × f)        f = 그 시각 평소 ≥ 5 인 종목들의 (M+K)/(B+K) 중앙값, 0.25~4
 * 를 세어 미 동부 요일별로 출력한다. 히스테리시스는 빼고 그 시각 판정만 센다.
 *
 * 입력 둘 중 하나:
 *   node scripts/backtest-market-factor.mjs <raddit.db>                — 이력 DB(읽기 전용)
 *   node scripts/backtest-market-factor.mjs --series <dir>              — /api/mention-series?ticker=… JSON 을 모은 폴더
 *     (series 의 b 는 배포된 서버가 계산한 평소다 — B2 이전 서버에서 받은 것을 넣어야 '전'이 맞다)
 * 규칙 상수는 raddit-astro/src/lib/signals.ts SIGNAL · marketFactor.ts MARKET 과 같게 유지한다.
 */
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const K = 2, DAY = 86_400, MIN_SNAPS = 48;
const LEVELS = [
  ["strong", { minM: 20, minDelta: 10, minRatio: 5 }],
  ["surge", { minM: 10, minDelta: 8, minRatio: 3 }],
  ["watch", { minM: 5, minDelta: 4, minRatio: 3 }],
];
const MARKET = { MIN_B: 5, MIN_N: 10, CLAMP: [0.25, 4] };

function judge(M, B) {
  const ratio = (M + K) / (B + K), delta = M - B;
  for (const [lv, t] of LEVELS) if (M >= t.minM && delta >= t.minDelta && ratio >= t.minRatio) return lv;
  return null;
}
function factorOf(pairs) {
  const rs = pairs.filter(([, b]) => b >= MARKET.MIN_B).map(([m, b]) => (m + K) / (b + K)).sort((a, b) => a - b);
  if (rs.length < MARKET.MIN_N) return 1;
  const h = rs.length >> 1;
  const med = rs.length % 2 ? rs[h] : (rs[h - 1] + rs[h]) / 2;
  return Math.min(MARKET.CLAMP[1], Math.max(MARKET.CLAMP[0], med));
}

/** → Map<ts, Array<[ticker, M, B]>> */
function fromSeries(dir) {
  const frames = new Map();
  for (const f of readdirSync(dir).filter(f => f.endsWith(".json"))) {
    const s = JSON.parse(readFileSync(join(dir, f), "utf8"));
    if (!Array.isArray(s.t)) continue;
    s.t.forEach((ts, i) => {
      if (s.m[i] == null || s.b[i] == null) return;
      if (!frames.has(ts)) frames.set(ts, []);
      frames.get(ts).push([s.ticker, s.m[i], s.b[i]]);
    });
  }
  return frames;
}
function fromDb(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const stamps = db.prepare("SELECT DISTINCT ts FROM mention_snap ORDER BY ts").all().map(r => Number(r.ts));
  const stmt = db.prepare("SELECT ticker, mentions, mentions_24h_ago AS m24 FROM mention_snap WHERE ts = ?");
  const byTs = new Map(stamps.map(ts => [ts, stmt.all(ts)]));
  const frames = new Map();
  const sums = new Map();
  let lo = 0, hi = 0;
  for (const ts of stamps) {
    while (hi < stamps.length && stamps[hi] < ts - DAY) { for (const r of byTs.get(stamps[hi])) sums.set(r.ticker, (sums.get(r.ticker) ?? 0) + Number(r.mentions)); hi++; }
    while (lo < hi && stamps[lo] < ts - 7 * DAY) { for (const r of byTs.get(stamps[lo])) sums.set(r.ticker, sums.get(r.ticker) - Number(r.mentions)); lo++; }
    const n = hi - lo;
    frames.set(ts, byTs.get(ts).map(r => [r.ticker, Number(r.mentions), n >= MIN_SNAPS ? (sums.get(r.ticker) ?? 0) / n : Number(r.m24 ?? 0)]));
  }
  return frames;
}

const args = process.argv.slice(2);
const si = args.indexOf("--series");
const frames = si >= 0 ? fromSeries(args[si + 1]) : args[0] ? fromDb(args[0]) : null;
if (!frames) { console.error("사용: node scripts/backtest-market-factor.mjs <raddit.db> | --series <dir>"); process.exit(2); }

const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const etDow = ts => {
  const d = new Date(ts * 1000).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short" });
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(d);
};
const row = () => ({ frames: 0, fsum: 0, before: 0, after: 0, beforeW: 0, afterW: 0, bDays: new Set(), aDays: new Set() });
const by = DOW.map(row);
const total = row();
for (const [ts, list] of [...frames].sort((a, b) => a[0] - b[0])) {
  const f = factorOf(list.map(([, m, b]) => [m, b]));
  const d = etDow(ts), day = new Date(ts * 1000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  for (const r of [by[d], total]) { r.frames++; r.fsum += f; }
  for (const [t, m, b] of list) {
    const lb = judge(m, b), la = judge(m, b * f);
    for (const r of [by[d], total]) {
      if (lb === "surge" || lb === "strong") { r.before++; r.bDays.add(`${day}:${t}`); }
      if (la === "surge" || la === "strong") { r.after++; r.aDays.add(`${day}:${t}`); }
      if (lb === "watch") r.beforeW++;
      if (la === "watch") r.afterW++;
    }
  }
}
const ts = [...frames.keys()].sort((a, b) => a - b);
console.log(`프레임 ${ts.length}개 · ${new Date(ts[0] * 1000).toISOString().slice(0, 13)}Z ~ ${new Date(ts.at(-1) * 1000).toISOString().slice(0, 13)}Z`);
console.log("| 요일(ET) | 프레임 | 시장 배수 평균 | 신호(급증·강) 종목×시각 전 → 후 | 신호 종목×일 전 → 후 | 관찰 종목×시각 전 → 후 |");
console.log("|---|---:|---:|---:|---:|---:|");
const line = (name, r) => r.frames && console.log(`| ${name} | ${r.frames} | ${(r.fsum / r.frames).toFixed(2)} | ${r.before} → ${r.after} | ${r.bDays.size} → ${r.aDays.size} | ${r.beforeW} → ${r.afterW} |`);
[1, 2, 3, 4, 5, 6, 0].forEach(d => line(DOW[d], by[d]));
line("**합계**", total);
