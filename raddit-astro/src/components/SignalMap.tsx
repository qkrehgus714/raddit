/**
 * 신호 탭 — 레딧 언급 지도 (#174).
 *
 * 가로 = 평소 언급, 세로 = 지금 언급(둘 다 로그). ×3 곡선 위 영역이 신호 구역이다.
 * 데이터는 /api/mention-history(시간별 72프레임). 가격은 신호 API 에서 받은 참고값만 보인다 —
 * 언급이 늘었다는 사실을 보여 줄 뿐 가격 방향을 예측하지 않는다.
 */
import { createSignal, createMemo, createEffect, onMount, onCleanup, Show, For } from "solid-js";
import type { MentionHistory } from "../lib/mentionHistory";
import {
  domainOf, endAnchored, labelCap, levelAt, linePath, listAt, makeScale, placeLabels, ratioCurve, ratioOf, sparkPaths,
  type Box, type ListItem,
} from "../lib/mentionMap";
import { fmtPrice, SESSION_TAG, STAGE_DESC, STAGE_NAME, type PriceSession, type Stage } from "../lib/format";

/** 신호 API 행에서 지도가 쓰는 부분 — 이름·단계·가격(참고) */
export interface MapSigInfo {
  ticker: string; name: string | null; stage: Stage;
  price: number | null; price_session?: PriceSession | null; p1: number | null;
}
/** 지도에서 고른 종목의 그 시각 값. at = "12:00" 같은 KST 시각 */
export interface MapPick { ticker: string; at: string; m: number | null; b: number | null; rank: number | null; ratio: number | null }

const LV_KO = { strong: "강", surge: "급증", watch: "관찰" } as const;

export function kstLabel(ts: number): { day: string; hm: string } {
  const d = new Date((ts + 9 * 3600) * 1000);
  return {
    day: `${d.getUTCMonth() + 1}/${d.getUTCDate()} (${"일월화수목금토"[d.getUTCDay()]})`,
    hm: String(d.getUTCHours()).padStart(2, "0") + ":00",
  };
}
const fmtB = (b: number) => (b < 0.05 ? "0" : b < 10 ? b.toFixed(1) : b.toFixed(0));

export default function SignalMap(props: {
  signals: () => MapSigInfo[];
  onOpen: (pick: MapPick, info: MapSigInfo | null) => void;
}) {
  const [hist, setHist] = createSignal<MentionHistory | null>(null);
  const [err, setErr] = createSignal("");
  const [W, setW] = createSignal(0);
  const [sel, setSel] = createSignal<string | null>(null);
  const [sheet, setSheet] = createSignal(false);
  let wrap!: HTMLDivElement;

  onMount(() => {
    fetch("/api/mention-history", { signal: AbortSignal.timeout(30000) })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: MentionHistory) => setHist(d))
      .catch(() => setErr("언급 이력을 불러오지 못했습니다"));
    const ro = new ResizeObserver(() => setW(Math.round(wrap.clientWidth)));
    ro.observe(wrap);
    setW(Math.round(wrap.clientWidth));
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setSheet(false); };
    window.addEventListener("keydown", esc);
    onCleanup(() => { ro.disconnect(); window.removeEventListener("keydown", esc); });
  });

  const n = () => hist()?.frames.length ?? 0;
  const pos = () => n() - 1; // 정적 지도: 마지막 시각. 재생은 후속 PR
  const info = createMemo(() => new Map(props.signals().map(s => [s.ticker, s])));
  const list = createMemo<ListItem[]>(() => (hist() && n() ? listAt(hist()!, pos()) : []));

  // 처음 열면 배수 1위를 선택(데스크톱 상세에 바로 보이게). 모바일 시트는 탭할 때만 연다.
  createEffect(() => { if (!sel() && list().length) setSel(list()[0].ticker); });

  const box = createMemo<Box>(() => {
    const w = Math.max(W(), 280), narrow = w < 500;
    return { W: w, H: Math.round(narrow ? w * 0.95 : Math.min(w * 0.75, 600)),
      pad: narrow ? { l: 34, r: 8, t: 10, b: 28 } : { l: 44, r: 14, t: 14, b: 32 } };
  });
  const scale = createMemo(() => (hist() ? makeScale(domainOf(hist()!), box()) : null));

  const statics = createMemo(() => {
    const s = scale(), h = hist(); if (!s || !h) return null;
    const bx = box(), narrow = bx.W < 500;
    const ticks = (lo: number, hi: number) => [0.1, 1, 10, 100, 1000].filter(v => Math.log10(v) >= lo - 1e-9 && Math.log10(v) <= hi);
    const curve = (k: number) => ratioCurve(k, h.K, s);
    const z = curve(3);
    const zone = z.length
      ? `${s.X0},${s.Y1} ${s.X0},${z[0][1]} ${z.map(p => p.join(",")).join(" ")} ${z[z.length - 1][0]},${s.Y1}` : "";
    const lines = ([[1, "×1 평소와 같음", 0.92], [3, "×3 신호 기준", narrow ? 0.3 : 0.85], [10, narrow ? "" : "×10", 0.45]] as const)
      .map(([k, t, f]) => {
        const p = curve(k); if (!p.length) return null;
        const e = p[Math.min(p.length - 1, Math.floor(p.length * f))];
        return { k, d: p.map(q => q.join(",")).join(" "), t, lx: e[0] - 4, ly: e[1] + 14 };
      }).filter(Boolean) as Array<{ k: number; d: string; t: string; lx: number; ly: number }>;
    // 오른쪽 끝 눈금은 축 제목("평소 언급(회) →")과 겹치면 뺀다
    const xt = ticks(s.lb0, s.lb1).filter(v => s.x(v) < s.X1 - 70 || !narrow);
    const blocked = lines.filter(l => l.t).map(l => endAnchored(l.t, l.lx, l.ly));
    return { xt, yt: ticks(s.lm0, s.lm1), zone, lines, blocked };
  });

  // 점 + 라벨 (그 시각에 목록에 있던 종목만)
  const pts = createMemo(() => {
    const s = scale(), h = hist(); if (!s || !h || !n()) return [];
    const i = pos();
    return h.tickers.flatMap(tk => {
      const m = h.m[tk][i], b = h.b[tk][i];
      if (m == null || b == null) return [];
      const lv = levelAt(h, tk, i), sig = lv === "strong" || lv === "surge";
      const isNew = i > 0 && h.m[tk][i - 1] == null;
      return [{ tk, x: s.x(b), y: s.y(m), r: sig ? Math.min(14, 3 + Math.sqrt(m) * 0.9) : 3.5, lv, sig, isNew, ratio: ratioOf(m, b, h.K) }];
    });
  });
  const labels = createMemo(() => {
    // 좁은 화면은 신호·선택 종목만 이름을 단다(관찰까지 달면 점을 덮는다)
    const narrow = box().W < 500;
    const cand = pts().filter(p => p.sig || p.tk === sel() || (!narrow && p.lv === "watch"));
    return placeLabels(cand.map(p => ({ id: p.tk, x: p.x, y: p.y, r: p.r,
      prio: (p.tk === sel() ? 1e6 : 0) + (p.sig ? 1e4 : 0) + p.ratio })), box(),
      { max: labelCap(box().W), blocked: statics()?.blocked ?? [],
        dots: pts().filter(p => p.sig || p.lv === "watch").map(p => ({ id: p.tk, x: p.x, y: p.y, r: p.r })) });
  });

  const pick = (tk: string): MapPick => {
    const h = hist()!, i = pos(), m = h.m[tk]?.[i] ?? null, b = h.b[tk]?.[i] ?? null;
    return { ticker: tk, at: kstLabel(h.frames[i]).hm + " KST", m, b, rank: h.r[tk]?.[i] ?? null, ratio: m != null && b != null ? ratioOf(m, b, h.K) : null };
  };
  const choose = (tk: string) => { setSel(tk); setSheet(true); };

  const det = createMemo(() => {
    const tk = sel(), h = hist(); if (!tk || !h || !h.m[tk]) return null;
    const sp = sparkPaths(h.m[tk], h.b[tk], h.K, 360, 110);
    return { tk, p: pick(tk), lv: levelAt(h, tk, pos()), sp, inf: info().get(tk) ?? null };
  });

  // 가격 참고선: 선택 종목의 최근 30거래일 종가 (/api/spark, 서버 10분 캐시). 등락색은 쓰지 않는다.
  const [spark, setSpark] = createSignal<{ tk: string; c: number[] } | null>(null);
  createEffect(() => {
    const tk = sel(); if (!tk) return;
    let live = true;
    onCleanup(() => { live = false; });
    fetch(`/api/spark?ticker=${encodeURIComponent(tk)}`, { signal: AbortSignal.timeout(20000) })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (live) setSpark({ tk, c: ((d?.points ?? []) as Array<{ c: number | null }>).map(p => p.c).filter((v): v is number => v != null).slice(-30) }); })
      .catch(() => { if (live) setSpark({ tk, c: [] }); });
  });
  const sparkFor = (tk: string) => (spark()?.tk === tk ? spark()!.c : null);

  const at = () => (n() ? kstLabel(hist()!.frames[pos()]) : null);
  const tempBase = () => n() > 0 && hist()!.baseline[pos()]?.[0] === "24h";

  return (
    <div class="smap">
      <div class="smap-head">
        <h2>레딧 언급 지도</h2>
        <span class="smap-at">{at() ? `${at()!.day} ${at()!.hm} KST 기준 · 1시간마다 갱신` : ""}</span>
      </div>
      <p class="smap-sub">가로 = 평소 언급, 세로 = 지금 언급(24시간, 둘 다 로그). ×3 곡선 위 색칠한 영역에 들어오면 신호입니다.
        {tempBase() ? " 이력이 7일 미만이라 평소 = 24시간 전 값입니다." : ""}</p>
      <div class="smap-split">
        <section class="smap-left" ref={wrap}>
          <Show when={hist() && n() > 0 && scale()} fallback={
            <div class="smap-empty" style={{ height: `${box().H}px` }}>
              {err() || (hist() ? "이력이 아직 없습니다" : <span class="smap-skel" aria-label="불러오는 중" />)}
            </div>
          }>
            <svg class="smap-svg" viewBox={`0 0 ${box().W} ${box().H}`} width={box().W} height={box().H}
              role="img" aria-label="평소 대비 지금 레딧 언급 지도">
              <g>
                <For each={statics()!.xt}>{(v) => <>
                  <line class="grid" x1={scale()!.x(v)} x2={scale()!.x(v)} y1={scale()!.Y1} y2={scale()!.Y0} />
                  <text class="axis" x={scale()!.x(v)} y={scale()!.Y0 + 15} text-anchor="middle">{v}</text>
                </>}</For>
                <For each={statics()!.yt}>{(v) => <>
                  <line class="grid" x1={scale()!.X0} x2={scale()!.X1} y1={scale()!.y(v)} y2={scale()!.y(v)} />
                  <text class="axis" x={scale()!.X0 - 6} y={scale()!.y(v) + 4} text-anchor="end">{v}</text>
                </>}</For>
                <Show when={statics()!.zone}><polygon class="zone" points={statics()!.zone} /></Show>
                <For each={statics()!.lines}>{(l) => <>
                  <polyline class={`diag${l.k === 3 ? " k" : ""}`} points={l.d} />
                  <Show when={l.t}><text class={`dl${l.k === 3 ? " k" : ""}`} x={l.lx} y={l.ly} text-anchor="end">{l.t}</text></Show>
                </>}</For>
                <text class="axis" x={scale()!.X1} y={box().H - 4} text-anchor="end">평소 언급(회) →</text>
                <text class="axis" x={scale()!.X0 + 4} y={scale()!.Y1 + 10}>↑ 지금 언급(회)</text>
              </g>
              <g>
                <For each={pts()}>{(p) => (
                  <g class="pt-g" onClick={() => choose(p.tk)}>
                    <circle class="hit" cx={p.x} cy={p.y} r={Math.max(p.r, 11)} />
                    <circle classList={{ pt: true, q: !p.sig, w: p.lv === "watch", sel: p.tk === sel() }} cx={p.x} cy={p.y} r={p.r}>
                      <title>{p.tk}</title>
                    </circle>
                  </g>
                )}</For>
              </g>
              <g>
                <For each={pts()}>{(p) => {
                  const l = () => labels().get(p.tk);
                  return <Show when={l()}>
                    <text classList={{ lab: true, q: !p.sig }} x={l()!.x} y={l()!.y}>{p.tk}</text>
                    <Show when={p.isNew && p.sig}><text class="newtag" x={l()!.x} y={l()!.y - 12}>NEW</text></Show>
                  </Show>;
                }}</For>
              </g>
            </svg>
          </Show>
        </section>

        <aside class="smap-right">
          <h3><span>지금 신호</span><span class="cnt">{hist() ? `${list().length}종목` : ""}</span></h3>
          <ul class="smap-rows">
            <Show when={list().length} fallback={
              <li class="smap-none">{hist() && n() ? "이 시각엔 ×3 을 넘은 종목이 없습니다" : ""}</li>
            }>
              <For each={list()}>{(it) => {
                const inf = () => info().get(it.ticker);
                return (
                  <li>
                    <button type="button" classList={{ sel: sel() === it.ticker }} onClick={() => choose(it.ticker)}>
                      <span class="t">{it.ticker}</span>
                      <span class="m">{it.m}회 · 평소 {fmtB(it.b)}<span class="lv">{LV_KO[it.level]}</span>
                        <Show when={inf()}><span class="st" title={STAGE_DESC[inf()!.stage]}>{STAGE_NAME[inf()!.stage]}</span></Show></span>
                      <span class="x">×{it.ratio.toFixed(1)}</span>
                    </button>
                  </li>
                );
              }}</For>
            </Show>
          </ul>

          <Show when={det()}>
            <div class="smap-det" classList={{ open: sheet() }} role="region" aria-label={`${det()!.tk} 상세`}>
              <div class="hd">
                <b>{det()!.tk}</b>
                <span class="nm">{det()!.inf?.name ?? ""}</span>
                <span class="x">{det()!.p.ratio != null ? `×${det()!.p.ratio!.toFixed(1)}` : "—"}</span>
                <button type="button" class="close" aria-label="닫기" onClick={() => setSheet(false)}>&times;</button>
              </div>
              <div class="cap">{det()!.p.m != null
                ? `지금 ${det()!.p.m}회 · 평소 ${fmtB(det()!.p.b!)}회${det()!.p.rank != null ? ` · 레딧 ${det()!.p.rank}위` : ""}${det()!.lv ? ` · ${LV_KO[det()!.lv!]}` : ""}`
                : "이 시각엔 레딧 언급 목록 밖"}
                <Show when={det()!.inf}>{" · "}<span title={STAGE_DESC[det()!.inf!.stage]}>{STAGE_NAME[det()!.inf!.stage]}</span></Show>
              </div>
              <svg class="spark" viewBox="0 0 360 110" aria-label={`${det()!.tk} 72시간 언급`}>
                <path class="ln-k" d={det()!.sp.k} /><path class="ln-b" d={det()!.sp.b} /><path class="ln-m" d={det()!.sp.m} />
              </svg>
              <div class="cap">실선 지금 언급 · 점선 평소 · 점점선 ×3 기준 — 최근 {n()}시간</div>
              <div class="px">
                <span class="lbl">가격(참고)</span>
                <Show when={det()!.inf && det()!.inf!.price != null} fallback={<span class="dim">신호 목록 밖 — 상세 차트에서 확인</span>}>
                  <b>{fmtPrice(det()!.inf!.price!)}</b>
                  <Show when={det()!.inf!.price_session && det()!.inf!.price_session !== "regular"}>
                    <span class="sig-flag">{SESSION_TAG[det()!.inf!.price_session!]}</span></Show>
                  <Show when={det()!.inf!.p1 != null}>
                    <span class="dim">당일 {det()!.inf!.p1! > 0 ? "+" : ""}{det()!.inf!.p1!.toFixed(1)}%</span></Show>
                </Show>
              </div>
              <Show when={sparkFor(det()!.tk)} fallback={<div class="pxl-empty">가격 불러오는 중…</div>}>
                <Show when={sparkFor(det()!.tk)!.length >= 2} fallback={<div class="pxl-empty">가격 이력 없음</div>}>
                  <svg class="pxl" viewBox="0 0 360 56" preserveAspectRatio="none" aria-label={`${det()!.tk} 최근 30거래일 종가`}>
                    <path d={linePath(sparkFor(det()!.tk)!, 360, 56)} />
                  </svg>
                  <div class="cap">최근 {sparkFor(det()!.tk)!.length}거래일 종가 {fmtPrice(Math.min(...sparkFor(det()!.tk)!))}–{fmtPrice(Math.max(...sparkFor(det()!.tk)!))} (참고)</div>
                </Show>
              </Show>
              <button type="button" class="open" onClick={() => props.onOpen(det()!.p, det()!.inf)}>상세 차트·지표 열기</button>
            </div>
          </Show>
          <p class="smap-warn">관심이 늘었다는 뜻일 뿐 가격 방향을 예측하지 않습니다.</p>
        </aside>
      </div>
    </div>
  );
}
