/** 기술 지표 계산. */
import { analysisText, type MsgKey, type Params } from "./i18n";

// 차트 탭은 봉 간격 기준(분·일·주·월·년) — 국내 증권 앱 관례 (#18).
// key가 API의 range 파라미터 값이고, 각 탭의 조회 구간(range)은 고정폭 캔버스에서
// 캔들이 읽히는 봉 수(~120–260개)가 되도록 잡았다.
export interface RangeSpec { range: string; interval: string; }
export const RANGE_SPEC: Record<string, RangeSpec> = {
  min:   { range: "1d",  interval: "5m"  }, // 당일 5분봉 (프리·애프터 포함 ~192봉)
  day:   { range: "6mo", interval: "1d"  }, // 6개월 일봉 (~124봉)
  week:  { range: "5y",  interval: "1wk" }, // 5년 주봉 (~260봉)
  month: { range: "10y", interval: "1mo" }, // 10년 월봉 (~120봉)
  year:  { range: "max", interval: "1mo" }, // 전체 월봉 → 서버에서 연봉으로 집계
};

export interface Point {
  t: number; o: number; h: number; l: number; c: number; v: number | null;
}

/**
 * 분석 문구. label·text 는 한국어(기존 응답 호환)이고, 화면은 label_key·key·params 로 화면 언어 문구를
 * 다시 만든다(i18n.analysisText).
 */
export interface Signal {
  tone: "up" | "down" | "flat"; label: string; text: string;
  label_key: MsgKey; key: MsgKey; params?: Params;
}
export interface AnalysisMsg { key: MsgKey; params?: Params }

export interface Analysis {
  summary: string;
  summary_key: MsgKey;
  signals: Signal[];
  indicators: Record<string, number | string | null>;
  /** indicators.macd_text 의 키 */
  macd: AnalysisMsg | null;
}

const sig = (tone: Signal["tone"], label_key: MsgKey, key: MsgKey, params?: Params): Signal => ({
  tone, label: analysisText("ko", label_key), text: analysisText("ko", key, params), label_key, key, ...(params ? { params } : {}),
});

function sma(values: number[], n: number): number | null {
  if (values.length < n) return null;
  return values.slice(-n).reduce((a, b) => a + b, 0) / n;
}

/**
 * RSI(14) 마지막 값 — 차트(rsiSeries)와 같은 Wilder 평활. 예전에는 최근 14일 단순 합으로
 * 따로 계산해 요약 문구의 RSI 가 차트 RSI 와 크게 달랐다(감사 C-1, 같은 데이터에서 88 vs 66).
 */
function rsi(closes: number[], n = 14): number | null {
  const s = rsiSeries(closes, n);
  return s.length ? s[s.length - 1] : null;
}

/** n일 지수이동평균 시계열 — values[n-1:] 구간에 정렬돼 반환. */
function emaSeries(values: number[], n: number): number[] | null {
  if (values.length < n) return null;
  const k = 2 / (n + 1);
  let ema = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  const out = [ema];
  for (const v of values.slice(n)) {
    ema = v * k + (1 - k) * ema;
    out.push(ema);
  }
  return out;
}

interface MacdResult { hist: number; cross: { days_ago: number; golden: boolean } | null; }

/** MACD(12·26·9) — 마지막 히스토그램 값과 가장 최근 시그널선 교차. */
function macd(closes: number[]): MacdResult | null {
  const e12 = emaSeries(closes, 12), e26 = emaSeries(closes, 26);
  if (!e12 || !e26) return null;
  const line = e12.slice(-e26.length).map((a, i) => a - e26[i]);
  const sig = emaSeries(line, 9);
  if (!sig) return null;
  const hist = line.slice(-sig.length).map((m, i) => m - sig[i]);
  let cross: MacdResult["cross"] = null;
  for (let i = hist.length - 1; i > 0; i--) {
    if ((hist[i] >= 0) !== (hist[i - 1] >= 0)) {
      cross = { days_ago: hist.length - 1 - i, golden: hist[i] >= 0 };
      break;
    }
  }
  return { hist: hist[hist.length - 1], cross };
}

/** Wilder-smoothed RSI(14) 시계열 — closes 와 동일 길이, 앞부분은 null. */
export function rsiSeries(closes: number[], n = 14): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length < n + 1) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  gain /= n; loss /= n;
  out[n] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d >= 0 ? d : 0, l = d < 0 ? -d : 0;
    gain = (gain * (n - 1) + g) / n;
    loss = (loss * (n - 1) + l) / n;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

/** MACD(12·26·9) 히스토그램 시계열 — closes 와 동일 길이, 앞부분은 null. */
export function macdHistSeries(closes: number[]): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  const e12 = emaSeries(closes, 12), e26 = emaSeries(closes, 26);
  if (!e12 || !e26) return out;
  // e12 aligned to closes[11:], e26 to closes[25:]. MACD line valid for closes-index i>=25.
  const off = closes.length - e26.length; // == 25
  // line over closes-indices 25..len-1
  const line: number[] = [];
  for (let j = 0; j < e26.length; j++) line.push(e12[j + (e12.length - e26.length)] - e26[j]);
  const sig = emaSeries(line, 9);
  if (!sig) return out;
  // sig aligned to line[8:] => closes-index 33.. . hist at closes-index (33+k).
  const lineStart = off; // 25
  for (let k = 0; k < sig.length; k++) {
    const ci = lineStart + 8 + k;
    out[ci] = line[8 + k] - sig[k];
  }
  return out;
}

export interface Divergence {
  t: number;            // 두 번째 피봇(신호 발생점) 시간 (초, candle time)
  type: "bull" | "bear";
  oscillator: "RSI" | "MACD";
}

/**
 * 가격 피봇 대 오실레이터 피봇 다이버전스 감지.
 * points: 캔들 시계열 (t 오름차순 정렬됨). 반환: 마커 위치(두 번째 피봇) 기준, t 오름차순.
 */
export function computeDivergences(points: Point[]): Divergence[] {
  const closes = points.map(p => p.c);
  const times = points.map(p => p.t);
  if (closes.length < 2) return [];

  const rsiOsc = rsiSeries(closes, 14);
  const macdOsc = macdHistSeries(closes);
  const { lows, highs } = findPivotIndices(closes, 3);

  const out: Divergence[] = [];
  // 노이즈 억제: 동일 i2 가 두 오실레이터에서 중복 감지되면 RSI 우선 1건만.
  const claimed = new Set<number>();

  // 임계치: RSI => |Δ| >= 1.5 ; MACD => 두 값 부호 동일 또는 |Δ|!=0 (방향 조건이 보장).
  const passes = (name: "RSI" | "MACD", o1: number, o2: number) =>
    name === "RSI" ? Math.abs(o2 - o1) >= 1.5 : true;

  const detect = (osc: (number | null)[], name: "RSI" | "MACD") => {
    // 연속하는 두 가격 '저점' (i1<i2)
    for (let a = 0; a + 1 < lows.length; a++) {
      const i1 = lows[a], i2 = lows[a + 1];
      const o1 = osc[i1], o2 = osc[i2];
      if (o1 == null || o2 == null || claimed.has(i2)) continue;
      const priceLL = closes[i2] < closes[i1];
      if (passes(name, o1, o2)) {
        // 정규 강세: priceLL && osc2 > osc1
        if (priceLL && o2 > o1) { out.push({ t: times[i2], type: "bull", oscillator: name }); claimed.add(i2); }
        // 히든 강세: !priceLL && osc2 < osc1
        else if (!priceLL && o2 < o1) { out.push({ t: times[i2], type: "bull", oscillator: name }); claimed.add(i2); }
      }
    }
    // 연속하는 두 가격 '고점' (i1<i2)
    for (let a = 0; a + 1 < highs.length; a++) {
      const i1 = highs[a], i2 = highs[a + 1];
      const o1 = osc[i1], o2 = osc[i2];
      if (o1 == null || o2 == null || claimed.has(i2)) continue;
      const priceHH = closes[i2] > closes[i1];
      if (passes(name, o1, o2)) {
        // 정규 약세: priceHH && osc2 < osc1
        if (priceHH && o2 < o1) { out.push({ t: times[i2], type: "bear", oscillator: name }); claimed.add(i2); }
        // 히든 약세: !priceHH && osc2 > osc1
        else if (!priceHH && o2 > o1) { out.push({ t: times[i2], type: "bear", oscillator: name }); claimed.add(i2); }
      }
    }
  };

  detect(rsiOsc, "RSI");
  detect(macdOsc, "MACD");

  out.sort((a, b) => a.t - b.t);
  return out;
}

/**
 * 가격 시계열에서 피봇(저점·고점) 인덱스 탐지 (window k).
 * arr[i]!=null 이고 arr[i] 가 i±k 구간의 (non-null) 최소면 저점, 최대면 고점.
 * 동일값 평탄구간(plateau) 은 첫 인덱스만 남겨 중복 집계를 막는다.
 */
function findPivotIndices(arr: number[], k = 3): { lows: number[]; highs: number[] } {
  const lows: number[] = [], highs: number[] = [];
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v == null) continue;
    let isLow = true, isHigh = true;
    for (let j = Math.max(0, i - k); j <= Math.min(arr.length - 1, i + k); j++) {
      if (j === i) continue;
      const nv = arr[j];
      if (nv == null) continue;
      if (v > nv) isLow = false;   // 더 작은 이웃 → 저점 아님
      if (v < nv) isHigh = false;  // 더 큰 이웃 → 고점 아님
    }
    if (isLow) {
      // plateau 중복 제거: 직전 저점과 인접·동일값이면 건너뛴다
      const prev = lows[lows.length - 1];
      if (prev === i - 1 && arr[prev] === v) continue;
      lows.push(i);
    }
    if (isHigh) {
      const prev = highs[highs.length - 1];
      if (prev === i - 1 && arr[prev] === v) continue;
      highs.push(i);
    }
  }
  return { lows, highs };
}

interface BollingerResult { pctb: number | null; width: number | null; squeeze: boolean; }

/** 볼린저밴드(20일, 2σ) — %B, 밴드 폭(%), 스퀴즈(폭이 최근 하위 20%) 여부. */
function bollinger(closes: number[], n = 20, k = 2.0): BollingerResult | null {
  if (closes.length < n) return null;
  const widths: number[] = [];
  for (let i = n; i <= closes.length; i++) {
    const win = closes.slice(i - n, i);
    const mid = win.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(win.reduce((a, c) => a + (c - mid) ** 2, 0) / n);
    if (mid) widths.push((2 * k * sd) / mid * 100);
  }
  const win = closes.slice(-n);
  const mid = win.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(win.reduce((a, c) => a + (c - mid) ** 2, 0) / n);
  const upper = mid + k * sd, lower = mid - k * sd;
  const pctb = upper > lower ? ((closes[closes.length - 1] - lower) / (upper - lower)) * 100 : null;
  const width = widths.length ? widths[widths.length - 1] : null;
  const recent = widths.slice(-120);
  const squeeze = width != null && recent.length >= 60 &&
    width <= [...recent].sort((a, b) => a - b)[Math.max(0, Math.floor(recent.length / 5) - 1)];
  return { pctb, width, squeeze };
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

export interface OverlayRow {
  t: number; s20: number | null; s50: number | null; bu: number | null; bl: number | null;
}

/**
 * 일봉 차트에 겹칠 20·50일 이동평균 + 볼린저밴드 시계열.
 * 반환: [{t, s20, s50, bu, bl}, ...] — 이력이 부족한 앞부분은 null.
 */
export function computeOverlays(dailyPoints: Point[], k = 2.0): OverlayRow[] {
  const closes = dailyPoints.map(p => p.c);
  return dailyPoints.map((p, i) => {
    const row: OverlayRow = { t: p.t, s20: null, s50: null, bu: null, bl: null };
    if (i + 1 >= 20) {
      const win = closes.slice(i - 19, i + 1);
      const mid = win.reduce((a, b) => a + b, 0) / 20;
      const sd = Math.sqrt(win.reduce((a, c) => a + (c - mid) ** 2, 0) / 20);
      row.s20 = round4(mid);
      row.bu = round4(mid + k * sd);
      row.bl = round4(mid - k * sd);
    }
    if (i + 1 >= 50) {
      row.s50 = round4(closes.slice(i - 49, i + 1).reduce((a, b) => a + b, 0) / 50);
    }
    return row;
  });
}

/** 1년치 일봉으로 기술 지표를 계산하고 시그널로 요약한다 (한국어 문구 + 화면 언어용 키). */
export function analyze(dailyPoints: Point[], meta: Record<string, unknown>): Analysis {
  const closes = dailyPoints.map(p => p.c);
  const volumes = dailyPoints.filter(p => p.v).map(p => p.v as number);
  if (closes.length < 5) {
    return { summary: analysisText("ko", "an.insufficient"), summary_key: "an.insufficient", signals: [], indicators: {}, macd: null };
  }

  const metaPrice = meta.regularMarketPrice as number | undefined;
  const price = metaPrice || closes[closes.length - 1];
  const sma20 = sma(closes, 20), sma50 = sma(closes, 50);
  const rsi14 = rsi(closes);
  const hi52 = Math.max(...closes), lo52 = Math.min(...closes);
  const pos52 = hi52 > lo52 ? ((price - lo52) / (hi52 - lo52)) * 100 : null;
  const metaVol = meta.regularMarketVolume as number | undefined;
  const volNow = metaVol || (volumes.length ? volumes[volumes.length - 1] : null);
  const avgVol = volumes.length ? sma(volumes, Math.min(20, volumes.length)) : null;
  const volRatio = volNow && avgVol ? volNow / avgVol : null;
  const recent = closes.slice(-21);
  const moves: number[] = [];
  for (let i = 1; i < recent.length; i++) {
    if (recent[i - 1]) moves.push(Math.abs(recent[i] / recent[i - 1] - 1) * 100);
  }
  const volatility = moves.length ? moves.reduce((a, b) => a + b, 0) / moves.length : null;
  const m = macd(closes);
  const bb = bollinger(closes);

  const signals: Signal[] = [];
  let score = 0;
  if (sma20 && sma50) {
    if (price > sma20 && sma20 > sma50) {
      signals.push(sig("up", "an.lbl.trend", "an.trend.up"));
      score += 1;
    } else if (price < sma20 && sma20 < sma50) {
      signals.push(sig("down", "an.lbl.trend", "an.trend.down"));
      score -= 1;
    } else {
      signals.push(sig("flat", "an.lbl.trend", "an.trend.mixed"));
    }
  }
  if (rsi14 != null) {
    if (rsi14 >= 70) {
      signals.push(sig("down", "an.lbl.rsi", "an.rsi.over", { v: rsi14.toFixed(0) }));
      score -= 1;
    } else if (rsi14 <= 30) {
      signals.push(sig("up", "an.lbl.rsi", "an.rsi.under", { v: rsi14.toFixed(0) }));
      score += 1;
    } else {
      signals.push(sig("flat", "an.lbl.rsi", "an.rsi.neutral", { v: rsi14.toFixed(0) }));
    }
  }
  let macdMsg: AnalysisMsg | null = null;
  if (m) {
    const cross = m.cross;
    // {when} 은 days 로 화면 언어에서 만든다 (오늘 / N일 전)
    if (cross && cross.days_ago <= 30) {
      macdMsg = { key: cross.golden ? "an.macdText.golden" : "an.macdText.dead", params: { days: cross.days_ago } };
    } else {
      macdMsg = { key: m.hist > 0 ? "an.macdText.up" : "an.macdText.down" };
    }
    if (cross && cross.days_ago <= 5) {
      if (cross.golden) {
        signals.push(sig("up", "an.lbl.macd", "an.macd.golden", { days: cross.days_ago }));
        score += 1;
      } else {
        signals.push(sig("down", "an.lbl.macd", "an.macd.dead", { days: cross.days_ago }));
        score -= 1;
      }
    } else if (m.hist > 0) {
      signals.push(sig("up", "an.lbl.macd", "an.macd.above"));
    } else {
      signals.push(sig("down", "an.lbl.macd", "an.macd.below"));
    }
  }
  if (bb && bb.pctb != null) {
    if (bb.pctb > 100) {
      signals.push(sig("down", "an.lbl.bb", "an.bb.above", { v: bb.pctb.toFixed(0) }));
      score -= 1;
    } else if (bb.pctb < 0) {
      signals.push(sig("up", "an.lbl.bb", "an.bb.below", { v: bb.pctb.toFixed(0) }));
      score += 1;
    }
    if (bb.squeeze) {
      signals.push(sig("flat", "an.lbl.bb", "an.bb.squeeze"));
    }
  }
  if (pos52 != null) {
    if (pos52 >= 80) {
      signals.push(sig("up", "an.lbl.w52", "an.w52.high", { v: pos52.toFixed(0) }));
    } else if (pos52 <= 20) {
      signals.push(sig("down", "an.lbl.w52", "an.w52.low", { v: pos52.toFixed(0) }));
    } else {
      signals.push(sig("flat", "an.lbl.w52", "an.w52.mid", { v: pos52.toFixed(0) }));
    }
  }
  if (volRatio != null) {
    if (volRatio >= 3) {
      signals.push(sig("up", "an.lbl.vol", "an.vol.spike", { v: volRatio.toFixed(1) }));
      score += 1;
    } else if (volRatio >= 1.5) {
      signals.push(sig("up", "an.lbl.vol", "an.vol.high", { v: volRatio.toFixed(1) }));
    } else if (volRatio < 0.7) {
      signals.push(sig("flat", "an.lbl.vol", "an.vol.low", { v: volRatio.toFixed(1) }));
    } else {
      signals.push(sig("flat", "an.lbl.vol", "an.vol.normal", { v: volRatio.toFixed(1) }));
    }
  }
  if (closes.length >= 6 && closes[closes.length - 6] && volumes.length >= 20) {
    const chg5 = (closes[closes.length - 1] / closes[closes.length - 6] - 1) * 100;
    const vol20Avg = sma(volumes, 20);
    const vr5 = vol20Avg ? (sma(volumes, 5) ?? 0) / vol20Avg : null;
    if (vr5 != null) {
      const chg5Txt = `${chg5 >= 0 ? "+" : ""}${chg5.toFixed(0)}`;
      if (chg5 >= 10 && vr5 < 0.8) {
        signals.push(sig("down", "an.lbl.flow", "an.flow.thinRally", { v: chg5Txt }));
        score -= 1;
      } else if (chg5 >= 10 && vr5 >= 1.3) {
        signals.push(sig("up", "an.lbl.flow", "an.flow.backedRally", { v: chg5Txt }));
        score += 1;
      } else if (chg5 <= -10 && vr5 >= 1.3) {
        signals.push(sig("down", "an.lbl.flow", "an.flow.heavyDrop", { v: chg5Txt }));
        score -= 1;
      }
    }
  }
  if (volatility != null && volatility >= 6) {
    signals.push(sig("down", "an.lbl.volatility", "an.volatility.high", { v: volatility.toFixed(1) }));
  }

  const summary_key: MsgKey = score >= 2 ? "an.sum.pos2" : score <= -2 ? "an.sum.neg2"
    : score > 0 ? "an.sum.pos1" : score < 0 ? "an.sum.neg1" : "an.sum.mixed";

  return {
    summary: analysisText("ko", summary_key),
    summary_key,
    signals,
    macd: macdMsg,
    indicators: {
      price, sma20, sma50, rsi14,
      high52: hi52, low52: lo52, pos52,
      vol_ratio: volRatio, volatility20: volatility,
      macd_text: macdMsg ? analysisText("ko", macdMsg.key, macdMsg.params) : null,
      macd_hist: m ? m.hist : null,
      bb_pctb: bb ? bb.pctb : null,
      bb_width: bb ? bb.width : null,
    },
  };
}
