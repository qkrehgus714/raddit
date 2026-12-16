/* raddit 새 시안(항목 71) 공용 엔진 — 세 시안이 같은 데이터·같은 움직임을 쓴다.
 * - 언어: ?lang=ko|en (KO 상승 빨강·하락 파랑 / EN 상승 초록·하락 빨강)
 * - 테마: ?theme=dark|light (기본 dark)
 * - ?still=1 : 재생 없이 최신 프레임에 고정(캡처용)
 * 지도 점은 프레임 사이를 로그 좌표에서 선형 보간 → 화면에서 등속으로 이동한다(앱 mapMotion.glideAt 과 같은 규칙).
 */
(function () {
  const D = window.RADDIT;
  const qs = new URLSearchParams(location.search);
  const lang = qs.get("lang") === "en" ? "en" : "ko";
  const theme = qs.get("theme") === "light" ? "light" : "dark";
  const still = qs.get("still") === "1";
  document.documentElement.lang = lang;
  document.documentElement.dataset.theme = theme;

  const S = {
    ko: {
      signals: "지금 신호", map: "언급 지도", detail: "상세", reddit_now: "레딧 지금", posts: "레딧 게시물",
      mentions24: "24시간 언급", usual: "평소", ratio: "급증 배수", rank: "레딧 순위", price: "가격(참고)",
      strong: "강", surge: "급증", watch: "관찰", early: "언급 먼저", active: "가격 동반",
      day: "일봉", m5: "5분봉", mention_line: "레딧 언급(24시간 합)", base_line: "평소", k3: "×3 기준",
      x_axis: "평소 언급(회) →", y_axis: "↑ 지금 언급(회)", now: "지금", hrs_ago: "시간 전",
      disclaimer: "언급량은 관심의 크기일 뿐 가격 방향을 알려 주지 않습니다. 투자 판단의 근거로 쓰지 마세요.",
      overnight: "야간 거래 · 가격은 참고용", updated: "갱신", scanned: "종목 스캔",
      back: "← 신호로", today: "당일", open_detail: "차트 열기", replay: "지난 12시간 재생",
      subreddit: "서브레딧", ago_h: "시간 전", ago_d: "일 전", ago_m: "분 전",
      rank_up: "순위 상승", vs24: "24시간 전", recent7: "최근 7일 신호", unrelated: "레딧 밖 급등",
      analysis: "기술 지표(참고)", buy: "매수 잔량", sell: "매도",
    },
    en: {
      signals: "Signals now", map: "Mention map", detail: "Detail", reddit_now: "Reddit now", posts: "Reddit posts",
      mentions24: "Mentions 24h", usual: "usual", ratio: "Surge ×", rank: "Reddit rank", price: "Price (ref.)",
      strong: "Strong", surge: "Surge", watch: "Watch", early: "Talk first", active: "With price",
      day: "Daily", m5: "5-min", mention_line: "Reddit mentions (24h sum)", base_line: "Usual", k3: "×3 line",
      x_axis: "Usual mentions →", y_axis: "↑ Mentions now", now: "now", hrs_ago: "h ago",
      disclaimer: "Mentions measure attention, not price direction. Not investment advice.",
      overnight: "Overnight · prices for reference", updated: "updated", scanned: "tickers scanned",
      back: "← Signals", today: "today", open_detail: "Open chart", replay: "Replay last 12h",
      subreddit: "subreddit", ago_h: "h ago", ago_d: "d ago", ago_m: "m ago",
      rank_up: "rank climb", vs24: "24h ago", recent7: "Signals, last 7 days", unrelated: "Moving without Reddit",
      analysis: "Indicators (reference)", buy: "Bid", sell: "Ask",
    },
  }[lang];

  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const fmt = {
    n: (v, d = 0) => v == null || !isFinite(v) ? "—" : Number(v).toLocaleString(lang === "ko" ? "ko-KR" : "en-US", { minimumFractionDigits: d, maximumFractionDigits: d }),
    usd: (v) => v == null ? "—" : "$" + (v >= 100 ? v.toFixed(2) : v >= 1 ? v.toFixed(2) : v.toFixed(3)),
    pct: (v) => v == null ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1) + "%",
    x: (v) => "×" + v.toFixed(1),
    dir: (v) => v > 0 ? "up" : v < 0 ? "down" : "flat",
    ago: (ts) => {
      const s = D.snap.ts - ts;
      if (s < 3600) return Math.max(1, Math.round(s / 60)) + (lang === "ko" ? "분 전" : "m ago");
      if (s < 86400 * 2) return Math.round(s / 3600) + (lang === "ko" ? "시간 전" : "h ago");
      return Math.round(s / 86400) + (lang === "ko" ? "일 전" : "d ago");
    },
    kst: (ts, withDate) => {
      const d = new Date((ts + 9 * 3600) * 1000);
      const hh = String(d.getUTCHours()).padStart(2, "0"), mm = String(d.getUTCMinutes()).padStart(2, "0");
      return (withDate ? `${d.getUTCMonth() + 1}/${d.getUTCDate()} ` : "") + `${hh}:${mm}`;
    },
  };
  const levelName = (lv) => S[lv] || lv;

  /* ───────── 지도 재생기 ───────── */
  const M = D.map;
  const NF = M.frames.length;
  const K = M.K;
  const SPAN = 12;            // 재생 구간(프레임 = 1시간)
  const STEP_MS = 1400;       // 한 프레임(1시간)을 1.4초에 — 점은 그 시간 동안 등속 이동
  const startF = NF - 1 - SPAN;
  const listeners = [];
  let head = still ? NF - 1 : startF; // 연속 프레임 위치(실수)
  let paused = false;
  let loopId = 0;
  const LV = { s: "strong", u: "surge", w: "watch" };

  function valAt(tk, f) {
    const i = Math.floor(f), k = f - i;
    const m0 = M.m[tk][i], m1 = M.m[tk][Math.min(NF - 1, i + 1)];
    const b0 = M.b[tk][i], b1 = M.b[tk][Math.min(NF - 1, i + 1)];
    // 위치는 로그 공간 선형 → 화면 등속. 숫자도 같은 비율로 움직인다.
    const lm = Math.log10(m0 + K) + (Math.log10(m1 + K) - Math.log10(m0 + K)) * k;
    const lb = Math.log10(Math.max(0.2, b0) + K) + (Math.log10(Math.max(0.2, b1) + K) - Math.log10(Math.max(0.2, b0) + K)) * k;
    const m = Math.pow(10, lm) - K, b = Math.pow(10, lb) - K;
    const lvc = (M.lv[tk] || "")[Math.round(f)] || "-";
    return { m, b, ratio: (m + K) / (b + K), level: LV[lvc] || null };
  }
  function frameTs(f) {
    const i = Math.floor(f), k = f - i;
    const a = M.frames[i], b = M.frames[Math.min(NF - 1, i + 1)];
    return a + (b - a) * k;
  }
  function snapshot() {
    return { head, ts: frameTs(head), get: (tk) => valAt(tk, head) };
  }
  let last = performance.now();
  function tick(now) {
    const dt = now - last; last = now;
    if (!paused && !still) {
      head += dt / STEP_MS;
      if (head >= NF - 1) { head = NF - 1; paused = true; const mark = ++loopId; setTimeout(() => { if (mark === loopId && paused && head >= NF - 1) { head = startF; paused = false; } }, 4000); }
    }
    const snap = snapshot();
    listeners.forEach((fn) => fn(snap));
    if (!still) requestAnimationFrame(tick);
  }
  const player = {
    on(fn) { listeners.push(fn); fn(snapshot()); },
    start() { last = performance.now(); requestAnimationFrame(tick); },
    get head() { return head; },
    get playing() { return !paused && !still; },
    seek(f) { loopId++; head = Math.max(0, Math.min(NF - 1, f)); paused = true; const snap = snapshot(); listeners.forEach((fn) => fn(snap)); },
    play() { if (head >= NF - 1) head = startF; paused = false; },
    pause() { paused = true; },
    NF, startF,
  };

  /* SVG 지도. o: {el, w, h, pad, label: n | tickers[], dotScale, grid, curves, mono} */
  function drawMap(o) {
    const W = o.w || Math.max(300, o.el.clientWidth), H = o.h || Math.max(260, o.el.clientHeight), P = Object.assign({ l: 44, r: 16, t: 16, b: 34 }, o.pad || {});
    const bMax = 1200, mMax = 1500;
    const X = (b) => P.l + (Math.log10(Math.max(0.2, b) + K) - Math.log10(0.2 + K)) / (Math.log10(bMax + K) - Math.log10(0.2 + K)) * (W - P.l - P.r);
    const Y = (m) => H - P.b - (Math.log10(Math.max(0, m) + K) - Math.log10(K)) / (Math.log10(mMax + K) - Math.log10(K)) * (H - P.t - P.b);
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("class", "map-svg");
    svg.setAttribute("role", "img"); svg.setAttribute("aria-label", S.map);
    const el = (tag, at, parent = svg) => { const e = document.createElementNS(ns, tag); for (const k in at) e.setAttribute(k, at[k]); parent.appendChild(e); return e; };
    // 신호 구역(×3 위)
    const curve = (k) => { let d = ""; for (let i = 0; i <= 80; i++) { const lb = Math.log10(0.2 + K) + (Math.log10(bMax + K) - Math.log10(0.2 + K)) * i / 80; const b = Math.pow(10, lb) - K; const m = k * (b + K) - K; d += (i ? "L" : "M") + X(b).toFixed(1) + "," + Math.max(P.t, Y(m)).toFixed(1); } return d; };
    el("path", { d: curve(3) + `L${W - P.r},${P.t}L${P.l},${P.t}Z`, class: "zone" });
    for (const v of [1, 10, 100, 1000]) {
      el("line", { x1: X(v), x2: X(v), y1: P.t, y2: H - P.b, class: "grid" });
      el("line", { x1: P.l, x2: W - P.r, y1: Y(v), y2: Y(v), class: "grid" });
      const tx = el("text", { x: X(v), y: H - P.b + 15, class: "tick", "text-anchor": "middle" }); tx.textContent = v >= 1000 ? "1k" : v;
      const ty = el("text", { x: P.l - 6, y: Y(v) + 3, class: "tick", "text-anchor": "end" }); ty.textContent = v >= 1000 ? "1k" : v;
    }
    el("path", { d: curve(1), class: "c1" });
    el("path", { d: curve(3), class: "c3" });
    el("path", { d: curve(10), class: "c10" });
    const ax = el("text", { x: W - P.r, y: H - 4, class: "axis", "text-anchor": "end" }); ax.textContent = S.x_axis;
    const ay = el("text", { x: P.l + 4, y: P.t + 11, class: "axis" }); ay.textContent = S.y_axis;
    const l3 = el("text", { x: X(60), y: Y(3 * 62 - K) - 6, class: "clabel" }); l3.textContent = S.k3;
    const trail = o.trail ? el("path", { class: "trail" }) : null;
    const trailDots = o.trail ? el("g", { class: "trail-h" }) : null;
    const g = el("g", { class: "dots" });
    const lastLv = (tk) => ((M.lv[tk] || "").slice(-1) || "-") !== "-";
    const labelSet = new Set([...(Array.isArray(o.label) ? o.label : []), ...D.items.map((i) => i.ticker), ...M.tickers.filter(lastLv)]);
    const dots = M.tickers.map((tk) => {
      const gg = el("g", { class: "dot", "data-tk": tk }, g);
      const c = el("circle", { r: 3 }, gg);
      const t = labelSet.has(tk) ? el("text", { class: "lbl", dx: 7, dy: 3.5 }, gg) : null;
      if (t) t.textContent = tk;
      return { tk, gg, c, t };
    });
    const sigOrder = D.items.map((i) => i.ticker);
    const sigRank = (tk) => { const k = sigOrder.indexOf(tk); return k < 0 ? 99 : k; };
    player.on((snap) => {
      for (const d of dots) {
        const v = snap.get(d.tk);
        const x = X(v.b), y = Y(v.m);
        d.gg.setAttribute("transform", `translate(${x.toFixed(2)},${y.toFixed(2)})`);
        const r = (o.dotScale || 1) * (v.level === "strong" ? 7 : v.level === "surge" ? 6 : v.level === "watch" ? 4.5 : 2.6);
        d.c.setAttribute("r", r);
        d.gg.setAttribute("class", "dot " + (v.level || "none") + (o.sel === d.tk ? " sel" : ""));
        if (d.t) d.t.setAttribute("dx", r + 4);
        d.x = x; d.y = y; d.r = r; d.lvl = v.level;
      }
      if (trail) {
        const n = o.trailHours || 24, pts = [];
        for (let f = Math.max(0, Math.floor(snap.head) - n); f <= Math.floor(snap.head); f++) { const v = valAt(o.trail, f); pts.push([X(v.b), Y(v.m), f]); }
        const v = snap.get(o.trail); pts.push([X(v.b), Y(v.m)]);
        trail.setAttribute("d", pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + "," + p[1].toFixed(1)).join(""));
        const hd = Math.floor(snap.head);
        trailDots.innerHTML = pts.slice(0, -1).filter((p) => p[2] < hd && (hd - p[2]) % 6 === 0).map((p) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.2"/><text x="${(p[0] - 6).toFixed(1)}" y="${(p[1] + 3).toFixed(1)}" text-anchor="end">${lang === "ko" ? (hd - p[2]) + "시간 전" : "−" + (hd - p[2]) + "h"}</text>`).join("");
      }
      // 이름표 겹침 피하기: 신호 종목 먼저, 이미 놓인 이름표와 겹치면 숨김
      const placed = [];
      const order = dots.filter((d) => d.t).sort((a, b) => (sigRank(a.tk) - sigRank(b.tk)));
      for (const d of order) {
        const w = d.tk.length * 7.5 + 4, bx = d.x + d.r + 4, by = d.y - 6;
        const hit = placed.some((p) => bx < p[0] + p[2] && bx + w > p[0] && by < p[1] + 12 && by + 12 > p[1]);
        d.t.style.display = hit ? "none" : "";
        if (!hit) placed.push([bx, by, w]);
      }
    });
    o.el.appendChild(svg);
    return svg;
  }

  /* ───────── 상세 차트: 가격 + 레딧 언급 겹침 ───────── */
  function drawChart(o) {
    const tk = o.ticker, dd = D.detail[tk], iv = o.interval || "5m";
    const LW = window.LightweightCharts;
    const shift = 9 * 3600; // KST 표시
    const up = css("--up"), down = css("--down");
    const chart = LW.createChart(o.el, {
      autoSize: true,
      layout: { background: { type: "solid", color: "transparent" }, textColor: css("--ink-3"), fontFamily: css("--mono") || "monospace", fontSize: o.fontSize || 11, attributionLogo: false },
      grid: { vertLines: { color: css("--grid") }, horzLines: { color: css("--grid") } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.3 } },
      leftPriceScale: { visible: o.leftScale !== false, borderVisible: false, scaleMargins: { top: 0.5, bottom: 0.02 } },
      timeScale: { borderVisible: false, timeVisible: iv === "5m", secondsVisible: false, rightOffset: 2 },
      crosshair: { mode: 0 },
    });
    let pts = iv === "5m" ? dd.min : dd.day;
    if (iv === "5m") pts = pts.filter((p) => p.t >= D.snap.ts - 26 * 3600);
    const candles = chart.addSeries(LW.CandlestickSeries, {
      upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down,
      priceLineVisible: true, priceLineColor: css("--ink-3"), lastValueVisible: true,
    });
    candles.setData(pts.map((p) => ({ time: p.t + shift, open: p.o, high: p.h, low: p.l, close: p.c })));
    if (o.volume !== false) {
      const vol = chart.addSeries(LW.HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, color: css("--vol"), lastValueVisible: false, priceLineVisible: false });
      chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.86, bottom: 0 } });
      vol.setData(pts.map((p) => ({ time: p.t + shift, value: p.v })));
    }
    // 언급: 5분봉이면 시간 단위 계단, 일봉이면 하루 단위(추정 일별 + 수집 이후 하루 마지막 값)
    const ms = dd.ms; let mser = [], bser = [], kser = [];
    if (iv === "5m") {
      const t0 = pts.length ? pts[0].t : 0;
      ms.t.forEach((t, i) => { if (t >= t0 - 3600) { mser.push({ time: t + shift, value: ms.m[i] }); bser.push({ time: t + shift, value: ms.b[i] }); kser.push({ time: t + shift, value: 3 * (ms.b[i] + ms.K) - ms.K }); } });
    } else {
      const byDay = new Map();
      if (ms.est) ms.est.t.forEach((t, i) => byDay.set(Math.floor(t / 86400), { m: ms.est.m[i] * 24 / 24, b: null }));
      ms.t.forEach((t, i) => byDay.set(Math.floor(t / 86400), { m: ms.m[i], b: ms.b[i] }));
      const days = new Set(pts.map((p) => Math.floor(p.t / 86400)));
      [...byDay.entries()].sort((a, b) => a[0] - b[0]).forEach(([d, v]) => {
        if (!days.has(d)) return;
        const p = pts.find((q) => Math.floor(q.t / 86400) === d);
        mser.push({ time: p.t + shift, value: v.m });
        if (v.b != null) bser.push({ time: p.t + shift, value: v.b });
      });
    }
    const ment = chart.addSeries(LW.LineSeries, { priceScaleId: "left", priceFormat: { type: "price", precision: 0, minMove: 1 }, color: css("--mention"), lineWidth: 2, lineType: iv === "5m" ? 1 : 0, lastValueVisible: true, priceLineVisible: false, title: lang === "ko" ? "언급" : "mentions" });
    ment.setData(mser);
    if (bser.length) chart.addSeries(LW.LineSeries, { priceScaleId: "left", color: css("--ink-3"), lineWidth: 1, lineStyle: 2, lastValueVisible: false, priceLineVisible: false, lineType: 1 }).setData(bser);
    if (kser.length) chart.addSeries(LW.LineSeries, { priceScaleId: "left", color: css("--mention-k"), lineWidth: 1, lineStyle: 1, lastValueVisible: false, priceLineVisible: false, lineType: 1 }).setData(kser);
    chart.timeScale().fitContent();
    return chart;
  }

  window.R = { D, S, lang, theme, still, fmt, levelName, player, drawMap, drawChart, css, valAt };
})();
