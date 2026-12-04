#!/usr/bin/env node
/**
 * 언급 급증 신호 백테스트 (#128, 설계 §2.5·§12-5).
 *
 * 이력 DB(mention_snap·quote_snap)로 시간 스냅샷마다 7일 기준선을 다시 계산해
 *   - 스냅샷당 동시 급증 수(중앙값·p90)
 *   - 새 이벤트/일 (같은 종목이 24h 안에 다시 걸리면 하나로 센다)
 *   - 단계별(직전 24h 가격 < +3% = 조기 / ≥ +3% = 진행) 이후 24h 수익률
 * 을 출력한다. 임계값을 바꿀 때마다 돌려 본다 (P6 재조정).
 *
 * 사용: node scripts/backtest-signals.mjs <raddit.db> [--minM 10 --minDelta 8 --minRatio 3]
 * 판정 규칙은 raddit-astro/src/lib/signals.ts 의 SIGNAL 과 같게 유지한다. DB 는 읽기 전용으로 연다.
 */
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const path = args.find(a => !a.startsWith("--"));
if (!path) { console.error("사용: node scripts/backtest-signals.mjs <raddit.db> [--minM N --minDelta N --minRatio N]"); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? Number(args[i + 1]) : d; };
const RULE = { minM: opt("minM", 10), minDelta: opt("minDelta", 8), minRatio: opt("minRatio", 3) };
const K = 2, DAY = 86_400, MIN_SNAPS = 48;

const db = new DatabaseSync(path, { readOnly: true });
const stamps = db.prepare("SELECT DISTINCT ts FROM mention_snap ORDER BY ts").all().map(r => Number(r.ts));
const snapStmt = db.prepare("SELECT ticker, mentions FROM mention_snap WHERE ts = ?");
const priceStmt = db.prepare("SELECT price FROM quote_snap WHERE ticker = ? AND ts BETWEEN ? AND ? ORDER BY ABS(ts - ?) LIMIT 1");

// 시각별 언급을 한 번만 읽어 둔다 (기준선 창 이동 합산용)
const byTs = new Map(stamps.map(ts => [ts, new Map(snapStmt.all(ts).map(r => [r.ticker, Number(r.mentions)]))]));

const concurrent = [];
const lastHit = new Map();
const events = [];
for (const ts of stamps) {
  const win = stamps.filter(s => s >= ts - 7 * DAY && s < ts - DAY);
  if (win.length < MIN_SNAPS) continue;
  const sums = new Map();
  for (const s of win) for (const [t, m] of byTs.get(s)) sums.set(t, (sums.get(t) ?? 0) + m);
  let n = 0;
  for (const [t, M] of byTs.get(ts)) {
    const B = (sums.get(t) ?? 0) / win.length;
    if (M >= RULE.minM && M - B >= RULE.minDelta && (M + K) / (B + K) >= RULE.minRatio) {
      n++;
      const prev = lastHit.get(t);
      if (prev == null || ts - prev >= DAY) events.push({ t, ts });
      lastHit.set(t, ts);
    }
  }
  concurrent.push(n);
}

const q = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };
const spanDays = stamps.length ? (stamps[stamps.length - 1] - stamps[0]) / DAY : 0;
console.log(`규칙 M≥${RULE.minM}, Δ≥${RULE.minDelta}, (M+2)/(B+2)≥${RULE.minRatio}`);
console.log(`스냅샷 ${stamps.length}개 (판정 가능 ${concurrent.length}) · 기간 ${spanDays.toFixed(1)}일`);
console.log(`동시 급증 중앙값 ${q(concurrent, 0.5)} / p90 ${q(concurrent, 0.9)}`);
console.log(`새 이벤트 ${events.length}건 · ${(events.length / Math.max(1, concurrent.length / 24)).toFixed(1)}건/일 (판정 가능 시간 기준)`);

const price = (t, at) => { const r = priceStmt.get(t, at - 2 * 3600, at + 2 * 3600, at); return r?.price ?? null; };
const groups = { "조기 (직전 24h < +3%)": [], "진행 (직전 24h ≥ +3%)": [] };
for (const e of events) {
  const p0 = price(e.t, e.ts), pPrev = price(e.t, e.ts - DAY), pNext = price(e.t, e.ts + DAY);
  if (p0 == null || pPrev == null || pNext == null) continue;
  const before = (p0 / pPrev - 1) * 100, after = (pNext / p0 - 1) * 100;
  groups[before < 3 ? "조기 (직전 24h < +3%)" : "진행 (직전 24h ≥ +3%)"].push(after);
}
for (const [k, v] of Object.entries(groups)) {
  const mean = v.reduce((a, b) => a + b, 0) / (v.length || 1);
  const up = v.filter(x => x > 0).length / (v.length || 1) * 100;
  console.log(`${k}: n=${v.length} · 이후 24h 중앙값 ${q(v, 0.5)?.toFixed(2)}% · 평균 ${mean.toFixed(2)}% · 상승 ${up.toFixed(0)}%`);
}
