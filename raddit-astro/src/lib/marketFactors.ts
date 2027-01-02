/**
 * 이력 프레임별 시장 배수 (B2) — 지도(mentionHistory)·상세 언급선(mentionSeries)이 같은 값을 쓴다.
 *
 * 평소 규칙은 signals·mentionSeries 와 같다: 창 [ts−7일, ts−1일) 의 스냅샷이 48개 이상이면 그 평균
 * (목록 밖이던 시각 0), 아니면 24시간 전 값. 프레임마다 7일 창을 SQL 로 다시 더하지 않고, 창이 한 시간씩
 * 밀릴 때 들어오는 스냅샷은 더하고 나가는 스냅샷은 빼는 굴러가는 합으로 구한다(메모리는 종목 수만큼).
 *
 * 과거 프레임의 값은 바뀌지 않는다(창이 모두 과거) — 프로세스 안에 쌓아 두고 새 정시분만 이어서 계산한다.
 */
import type { DatabaseSync } from "node:sqlite";
import { SIGNAL, baselineWindow } from "./signals";
import { marketFactor } from "./marketFactor";

interface State {
  /** 처리한 마지막 프레임 ts */
  last: number;
  out: Map<number, number>;
  /** 창 안 종목별 언급 합 */
  sums: Map<string, number>;
  /** 창 안 스냅샷 ts (오름차순) */
  win: number[];
}
let state: State | null = null;

export function _resetMarketFactorCache(): void { state = null; }

export function marketFactors(db: DatabaseSync): Map<number, number> {
  const lastTs = Number((db.prepare("SELECT MAX(ts) AS t FROM mention_snap").get() as { t: number | null }).t ?? 0);
  if (!lastTs) return new Map();
  if (state && state.last >= lastTs) return state.out;
  const st: State = state ?? { last: 0, out: new Map(), sums: new Map(), win: [] };

  const rowsAt = db.prepare("SELECT ticker, mentions, mentions_24h_ago AS m24 FROM mention_snap WHERE ts = ?");
  const firstNew = st.last
    ? st.last + 1
    : Number((db.prepare("SELECT MIN(ts) AS t FROM mention_snap").get() as { t: number }).t);
  const frames = (db.prepare("SELECT DISTINCT ts FROM mention_snap WHERE ts >= ? AND ts <= ? ORDER BY ts")
    .all(firstNew, lastTs) as Array<{ ts: number }>).map(r => Number(r.ts));
  // 창에 들어올 수 있는 스냅샷 — 첫 새 프레임의 창 시작부터, 이미 창에 든 것 뒤로
  const stamps = (db.prepare("SELECT DISTINCT ts FROM mention_snap WHERE ts >= ? AND ts < ? ORDER BY ts")
    .all(baselineWindow(firstNew)[0], baselineWindow(lastTs)[1]) as Array<{ ts: number }>)
    .map(r => Number(r.ts)).filter(t => !st.win.length || t > st.win[st.win.length - 1]);
  const add = (ts: number, sign: 1 | -1) => {
    for (const r of rowsAt.all(ts) as Array<{ ticker: string; mentions: number }>) {
      const v = (st.sums.get(r.ticker) ?? 0) + sign * Number(r.mentions);
      if (v <= 1e-9) st.sums.delete(r.ticker); else st.sums.set(r.ticker, v);
    }
  };
  let si = 0;
  for (const ts of frames) {
    const [from, to] = baselineWindow(ts);
    while (si < stamps.length && stamps[si] < to) { if (stamps[si] >= from) { add(stamps[si], 1); st.win.push(stamps[si]); } si++; }
    while (st.win.length && st.win[0] < from) { add(st.win[0], -1); st.win.shift(); }
    const n = st.win.length;
    const use7d = n >= SIGNAL.MIN_BASELINE_SNAPS;
    const pairs: Array<[number, number]> = [];
    for (const r of rowsAt.all(ts) as Array<{ ticker: string; mentions: number; m24: number | null }>) {
      const b = use7d ? (st.sums.get(r.ticker) ?? 0) / n : Number(r.m24 ?? 0);
      pairs.push([Number(r.mentions), b]);
    }
    st.out.set(ts, marketFactor(pairs, SIGNAL.K));
    st.last = ts;
  }
  state = st;
  return st.out;
}
