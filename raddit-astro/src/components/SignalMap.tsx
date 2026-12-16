/**
 * 신호 탭 — 레딧 언급 지도 (#174).
 *
 * 가로 = 평소 언급, 세로 = 지금 언급(둘 다 로그). ×3 곡선 위 영역이 신호 구역이다.
 * 데이터는 /api/mention-history(시간별 72프레임). 가격은 신호 API 에서 받은 참고값만 보인다 —
 * 언급이 늘었다는 사실을 보여 줄 뿐 가격 방향을 예측하지 않는다.
 *
 * 움직임: 72시간 재생(재생·일시정지·속도·슬라이더), 프레임 사이 보간, 6시간 꼬리,
 * ×3(강·급증) 진입 순간 파동과 목록 강조, 새로 들어온 종목 페이드인, 숫자 카운트업.
 * 페이지가 열려 있으면 정시+5분마다 다시 받아 새 프레임이 하나 붙으면 한 칸 움직인다.
 * 지금 시각을 보는 동안의 상시 움직임(mapMotion.ts):
 *  - 미끄러짐: 실시간·정시 새 값이 오면 점이 다음 갱신 예정 시각까지 등속으로 새 자리로 간다.
 *    숫자·목록·판정은 즉시 새 값. 3px 넘게 남으면 점선 고리가 실제 자리를 표시. 1~15fps 가변.
 *  - 맥박: 신호·관찰 종목 중 최근 약 3시간 언급이 는 점만 제자리에서 밝아졌다 어두워진다(20fps).
 * prefers-reduced-motion 이면 보간·파동·꼬리·미끄러짐·맥박 없이 시각 단위 정지 화면.
 * 탭이 숨으면 모든 루프를 멈추고, 지도가 화면 밖이면 미끄러짐·맥박 루프도 멈춘다.
 */
import { batch, type JSX, createSignal, createMemo, createEffect, onMount, onCleanup, Show, For } from "solid-js";
import type { MentionHistory } from "../lib/mentionHistory";
import { advance, crossings, interp, mergeUpdate, nextFetchDelay, onlyTickers, remapPos, sameLive, withLive, type LiveSnap, type PlayerState, type Speed } from "../lib/mapPlayer";
import {
  enteredSignal, glideAt, glideDuration, glideFps, glideFrom, growthRate, phaseOf, pulsePeriod, pulseWave, PULSE_FPS,
  type Glide, type XY,
} from "../lib/mapMotion";
import {
  domainOf, endAnchored, labelCands, labelCap, levelAt, linePath, listAt, makeScale, placeLabels, ratioCurve, ratioOf, sparkPaths,
  type Box, type ListItem,
} from "../lib/mentionMap";
import { fmtPrice, sessionTag, stageDesc, stageName, type PriceSession, type Stage } from "../lib/format";
import { makeT, translate, type Lang } from "../lib/i18n";
import { stars } from "../lib/hype";

/** 신호 API 행에서 지도가 쓰는 부분 — 이름·단계·가격(참고) */
export interface MapSigInfo {
  ticker: string; name: string | null; stage: Stage;
  price: number | null; price_session?: PriceSession | null; p1: number | null;
  /** 오른쪽 신호 카드에 한 줄로 보이는 최근 뉴스 제목 (#211) */
  news_title?: string | null;
}
/** 지도에서 고른 종목의 그 시각 값. at = "12:00" 같은 KST 시각 */
export interface MapPick {
  ticker: string; at: string; m: number | null; b: number | null; rank: number | null; ratio: number | null;
  /** 지금 시각을 보고 있었나 — 아니면 현재 단계를 과거 언급과 섞지 않는다 */
  now: boolean;
}

type Level = "strong" | "surge" | "watch";

export function kstLabel(ts: number, lang: Lang = "ko"): { day: string; hm: string } {
  const d = new Date((ts + 9 * 3600) * 1000);
  const wd = translate(lang, "map.weekdays");
  const days = wd.includes(",") ? wd.split(",") : [...wd];
  return {
    day: `${d.getUTCMonth() + 1}/${d.getUTCDate()} (${days[d.getUTCDay()]})`,
    hm: String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0"),
  };
}
const fmtB = (b: number) => (b < 0.05 ? "0" : b < 10 ? b.toFixed(1) : b.toFixed(0));
const ease = (f: number) => f * f * (3 - 2 * f);
const TRAIL = 6;          // 꼬리: 최근 6시간
const RIPPLE_MS = 1100;
const COUNT_MS = 600;
const FLASH_MS = 1200;
/** 실시간 점 재조회 간격 — 서버 폴러(장중 90초)가 값을 바꾸는 주기보다 짧게 */
const LIVE_MS = 60_000;
const hms = (ts: number) => new Date((ts + 9 * 3600) * 1000).toISOString().slice(11, 19);

export default function SignalMap(props: {
  lang: Lang;
  signals: () => MapSigInfo[];
  /** 신호 조회 상태 문구 — 불러오는 중·실패면 "신호 목록 밖"이라 단정하지 않는다. 정상이면 "" */
  sigNote?: () => string;
  onOpen: (pick: MapPick, info: MapSigInfo | null) => void;
  /** 지도 카드 머리에 붙는 세션 배지(야간 등) — Dashboard 가 그린다 (#211) */
  badge?: () => JSX.Element;
  /** 효과음 (#211): 종목이 ×3 구역에 들어올 때 · 실시간 값이 바뀔 때 · 버튼 */
  sfx?: { play: (n: "tick" | "chime" | "click") => void };
  /** 종목이 ×3 구역에 막 들어왔을 때 — Dashboard 가 급증 토스트를 띄운다 (#211, 디자인 B) */
  onSurge?: (tickers: string[]) => void;
}) {
  const lang = props.lang;
  const t = makeT(lang);
  const lv = (l: Level) => t(`level.${l}`);
  /** 시간별 이력(/api/mention-history) */
  const [base, setBase] = createSignal<MentionHistory | null>(null);
  /** 실시간 스냅샷(/api/mention-live) — 평소엔 1개, 이동 애니메이션 동안 직전 것까지 2개 */
  const [lives, setLives] = createSignal<LiveSnap[]>([]);
  const [liveInfo, setLiveInfo] = createSignal<{ checked: number; changed: number; poll: number } | null>(null);
  /** 보기 범위 (F1): 전체 / $5 미만 소형주만. 이 브라우저에만 기억한다 */
  const SCOPE_KEY = "raddit-map-scope";
  const [smallOnly, setSmallOnly] = createSignal(false);
  onMount(() => { try { setSmallOnly(localStorage.getItem(SCOPE_KEY) === "small"); } catch { /* 저장소 없음 */ } });
  const pickScope = (small: boolean) => {
    setSmallOnly(small);
    try { localStorage.setItem(SCOPE_KEY, small ? "small" : "all"); } catch { /* 저장소 없음 */ }
  };
  /** 화면에 그리는 데이터 = 이력 + 실시간 프레임 (소형주만 보기면 서버가 고른 $5 미만 종목만) */
  const hist = createMemo(() => {
    const b = base();
    if (!b) return null;
    const h = withLive(b, lives());
    return smallOnly() ? onlyTickers(h, new Set(b.small ?? [])) : h;
  });
  const [err, setErr] = createSignal("");
  const [W, setW] = createSignal(0);
  const [sel, setSel] = createSignal<string | null>(null);
  const [sheet, setSheet] = createSignal(false);
  let wrap!: HTMLDivElement;

  const rmq = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const [ps, setPs] = createSignal<PlayerState>({ pos: 0, playing: false, speed: 1, reduced: !!rmq?.matches, follow: true });
  const [now, setNow] = createSignal(0);
  const [ripples, setRipples] = createSignal<Array<{ id: number; tk: string; t0: number }>>([]);
  const [flash, setFlash] = createSignal<Set<string>>(new Set());
  /** 자동으로 최신 시각까지 움직이는 중(정시·실시간 한 칸 이동) — 이동 중에도 '지금'으로 본다 */
  const [toNow, setToNow] = createSignal(false);
  let countT0 = -1e9, countFrom = -1;

  // ── rAF 루프: 재생 중이거나 파동·카운트업이 남아 있을 때만 돈다
  let raf = 0, lastT = 0, alive = true;
  const busy = (t: number) => ps().playing || ripples().length > 0 || t - countT0 < COUNT_MS;
  const frame = (t: number) => {
    raf = 0;
    const dt = lastT ? Math.min(0.25, (t - lastT) / 1000) : 0;
    lastT = t;
    setNow(t);
    const s = ps();
    if (s.playing) setPs(advance(s, dt, n()));
    if (ripples().some(r => t - r.t0 >= RIPPLE_MS)) setRipples(ripples().filter(r => t - r.t0 < RIPPLE_MS));
    // frame 안에서 setPs 가 효과를 돌려 kick() 으로 이미 예약했을 수 있다 — 콜백은 하나만
    if (busy(t) && !document.hidden) { if (!raf) raf = requestAnimationFrame(frame); }
    else lastT = 0;
  };
  const kick = () => { if (alive && !raf && typeof document !== "undefined" && !document.hidden) { lastT = 0; raf = requestAnimationFrame(frame); } };

  // ── 정시 재조회: 새 프레임이 하나 붙으면 마지막을 보고 있던 경우 한 칸 이동
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (ms: number, retry = 0) => { clearTimeout(timer); if (alive) timer = setTimeout(() => load(retry), ms); };
  const load = (retry = 0) => {
    fetch("/api/mention-history", { signal: AbortSignal.timeout(30000), cache: "no-cache" })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: MentionHistory) => {
        if (!alive) return;
        // 새 정시 프레임 여부는 이력끼리 비교한다(실시간 프레임이 더 최근이어도 이력은 바꿔 넣어야 한다)
        const old = base(), u = mergeUpdate(old, d), s = ps();
        setErr("");
        if (u.step === "none") {
          // 처음부터 비어 있으면 빈 이력으로 확정한다("이력이 아직 없습니다" + 실시간 시작)
          if (!old) setBase(d);
          // 수집이 늦었을 수 있다 — 10분 뒤 두 번까지 다시
          return schedule(retry < 2 ? 10 * 60_000 : nextFetchDelay(Date.now()), retry < 2 ? retry + 1 : 0);
        }
        const nn = withLive(d, lives()).frames.length, last = nn - 1;
        // 실시간 점이 이미 지금 위치에 있으면 정시 이력은 조용히 바꿔 넣는다(같은 값을 두 번 움직이지 않게)
        const animate = u.step === "one" && !lives().length && s.follow && !s.playing && !s.reduced && nn > 1;
        // 데이터와 위치를 한 번에 바꾼다 — 따로 바꾸면 중간에 엉뚱한 시각(0번)의 목록이 잠깐 계산된다
        batch(() => {
          setBase(d);
          if (animate) { setPs({ ...s, pos: last - 1, playing: true, follow: false }); setToNow(true); }
          else if (s.follow || !old) setPs({ ...s, pos: last, playing: false, follow: true });
          // 과거를 보던 중이면 같은 시각(ts)을 새 배열에서 찾아 계속 본다
          else setPs({ ...s, pos: Math.min(last, remapPos(hist()?.frames ?? old.frames, withLive(d, lives()).frames, s.pos)) });
        });
        if (animate) kick();
        schedule(nextFetchDelay(Date.now()));
      })
      .catch(() => {
        if (!alive) return;
        if (!hist()) setErr(t("map.historyFailed"));
        schedule(retry < 2 ? 10 * 60_000 : nextFetchDelay(Date.now()), retry < 2 ? retry + 1 : 0);
      });
  };

  // ── 실시간 점: 화면이 보이는 동안 LIVE_MS 마다 서버 폴러 결과를 받는다.
  // 값이 바뀌면 숫자·목록·판정은 바로 새 값, 점 위치는 미끄러짐 효과(아래)가 다음 갱신까지 등속으로 옮긴다.
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  /** 미끄러짐 길이 = 다음 갱신 예정까지(서버 확인 주기, 클라이언트 조회 간격 이상) */
  let glideMs = LIVE_MS, snapGlide = false;
  const applyLive = (d: LiveSnap) => {
    if (!d.ts) return; // 서버가 막 재기동해 아직 계산 전
    if (d.ts < (liveInfo()?.checked ?? 0)) return; // 늦게 도착한 옛 응답
    setLiveInfo({ checked: d.ts, changed: d.changed_at, poll: d.poll_s ?? 90 });
    glideMs = glideDuration(d.poll_s, LIVE_MS);
    const b = base(), cur = lives()[lives().length - 1];
    // 지도 값(언급·기준선·순위·등급)이 하나라도 바뀌었을 때만 바꿔 넣는다
    if (!b || (cur && (d.ts <= cur.ts || sameLive(cur, d)))) return;
    const nextH = withLive(b, [d]);
    if (nextH === b) return; // 정시 이력보다 오래된 값
    const s = ps(), prevH = hist();
    // 페이지를 연 직후 첫 실시간 값은 '새로 온 값'이 아니라 처음 보여 주는 지금 값 — 미끄러지지 않고 바로 자리
    if (!cur) snapGlide = true;
    batch(() => { setLives([d]); if (s.follow) setPs({ ...s, pos: nextH.frames.length - 1 }); });
    if (cur) props.sfx?.play("tick");
    // ×3 진입 파동: 지금 보던 화면 → 새 값 사이에 강·급증으로 들어온 종목
    if (s.follow && !s.playing && !s.reduced && prevH?.frames.length) {
      const h = hist();
      if (h) fire(enteredSignal(prevH.lv, prevH.frames.length - 1, h.lv, h.frames.length - 1));
    }
  };
  let liveSeq = 0;
  const pollLive = () => {
    clearTimeout(liveTimer);
    if (!alive || typeof document === "undefined" || document.hidden) return;
    const my = ++liveSeq; // 탭 복귀로 요청이 겹치면 마지막 것만 다음 조회를 예약한다
    fetch("/api/mention-live", { signal: AbortSignal.timeout(20000), cache: "no-cache" })
      .then(r => (r.ok ? r.json() : null))
      .then((d: LiveSnap | null) => { if (d && alive) applyLive(d); })
      .catch(() => {})
      .finally(() => { if (alive && my === liveSeq && !document.hidden) liveTimer = setTimeout(pollLive, LIVE_MS); });
  };
  // 이력이 처음 들어오면 실시간도 바로 한 번
  let liveStarted = false;
  createEffect(() => { if (base() && !liveStarted) { liveStarted = true; pollLive(); } });

  onMount(() => {
    load();
    const onRm = (e: MediaQueryListEvent) => setPs(advance({ ...ps(), reduced: e.matches }, 0, n()));
    rmq?.addEventListener("change", onRm);
    const onVis = () => {
      if (document.hidden) { cancelAnimationFrame(raf); raf = 0; lastT = 0; clearTimeout(liveTimer); stopAmb(); }
      else { kick(); kickAmb(); if (liveStarted) pollLive(); }
    };
    document.addEventListener("visibilitychange", onVis);
    onCleanup(() => {
      alive = false; clearTimeout(flashT);
      rmq?.removeEventListener("change", onRm);
      document.removeEventListener("visibilitychange", onVis);
      cancelAnimationFrame(raf); raf = 0; clearTimeout(timer); clearTimeout(liveTimer); stopAmb();
    });
    const ro = new ResizeObserver(() => setW(Math.round(wrap.clientWidth)));
    ro.observe(wrap);
    // 지도가 화면 밖이면 미끄러짐·맥박 그리기를 멈춘다(미끄러짐은 시계 기준이라 돌아오면 제자리)
    if (typeof IntersectionObserver === "function") {
      const io = new IntersectionObserver((es) => {
        const v = es[es.length - 1].isIntersecting;
        setOnScreen(v);
        if (v) kickAmb(); else stopAmb();
      });
      io.observe(wrap);
      onCleanup(() => io.disconnect());
    }
    setW(Math.round(wrap.clientWidth));
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setSheet(false); };
    window.addEventListener("keydown", esc);
    onCleanup(() => { ro.disconnect(); window.removeEventListener("keydown", esc); });
  });

  const n = () => hist()?.frames.length ?? 0;
  const last = () => Math.max(0, n() - 1);
  /** 목록·라벨·상세가 쓰는 정수 시각 — 보간 중엔 가까운 쪽 */
  const pos = createMemo(() => Math.min(last(), Math.max(0, Math.round(ps().pos))));
  const i0 = () => Math.min(last(), Math.max(0, Math.floor(ps().pos)));
  const frac = () => (ps().reduced ? 0 : ease(Math.max(0, ps().pos - i0())));

  // 시각이 한 칸 전진하면 파동·목록 강조, 그 밖의 변화는 카운트업만
  let prevPos = -1, prevHist: MentionHistory | null = null;
  let flashT: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const p = pos(), h = hist(); if (!h) return;
    // 데이터가 바뀌면(정시 갱신) 인덱스가 밀렸을 수 있다 — 비교 기준만 새로 잡는다
    if (h !== prevHist) { prevHist = h; prevPos = p; return; }
    const from = prevPos; prevPos = p;
    if (from < 0 || from === p || ps().reduced) return;
    countFrom = from; countT0 = performance.now();
    fire(crossings(h.lv, from, p));
    kick();
  });
  /** ×3(강·급증) 진입 파동과 목록 강조 */
  function fire(crossed: string[]) {
    if (!crossed.length) return;
    const t = performance.now();
    setRipples([...ripples(), ...crossed.map((tk, k) => ({ id: t + k, tk, t0: t }))]);
    setFlash(new Set(crossed));
    props.sfx?.play("chime");
    props.onSurge?.(crossed);
    clearTimeout(flashT);
    flashT = setTimeout(() => setFlash(new Set<string>()), FLASH_MS);
    kick();
  }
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
    const lines = ([[1, t("map.line1"), 0.92], [3, t("map.line3"), narrow ? 0.3 : 0.85], [10, narrow ? "" : "×10", 0.45]] as const)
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

  // 프레임별 화면 좌표 (종목 × 72) — 축이 바뀔 때만 다시 계산
  const XY = createMemo(() => {
    const s = scale(), h = hist(); if (!s || !h) return {} as Record<string, Array<[number, number] | null>>;
    const out: Record<string, Array<[number, number] | null>> = {};
    for (const tk of h.tickers) out[tk] = h.m[tk].map((m, j) => (m == null || h.b[tk][j] == null ? null : [s.x(h.b[tk][j]!), s.y(m)]));
    return out;
  });

  // ── ③ 미끄러짐: 지금 시각을 보는 동안 점의 목표 자리가 바뀌면 그려진 자리에서 등속으로 따라간다
  /** 움직이는 점들. 목표는 XY() 마지막 칸 — 축이 바뀌어도 그릴 때 다시 계산한다 */
  const glides = new Map<string, Glide>();
  /** 직전 목표 자리(화면 좌표). null = 지금 시각을 보고 있지 않음 */
  let prevTo: Map<string, XY> | null = null, prevW = 0, glidePxS = 0;
  /** 미끄러짐 그리기 시계 — 바꿀 때만 draw 가 다시 계산된다 */
  const [gNow, setGNow] = createSignal(0);
  const ambient = () => { const s = ps(); return s.follow && !s.playing && !s.reduced; };
  const glideSpeed = () => {
    let v = 0;
    for (const [tk, g] of glides) { const to = prevTo?.get(tk); if (to) v = Math.max(v, Math.hypot(to[0] - g.from[0], to[1] - g.from[1]) / (g.dur / 1000)); }
    return v;
  };
  createEffect(() => {
    const xy = XY(), L = last(), w = box().W, on = ambient() && n() > 0;
    const t = performance.now();
    const targets = () => { const m = new Map<string, XY>(); for (const tk in xy) { const p = xy[tk][L]; if (p) m.set(tk, p); } return m; };
    // 재생·과거 보기·움직임 줄이기, 또는 크기가 바뀌면(옛 화면 좌표라 의미 없음) 이동 없이 바로 자리
    if (!on || w !== prevW || snapGlide) {
      prevW = w; snapGlide = false;
      if (glides.size) { glides.clear(); setGNow(t); }
      prevTo = on ? targets() : null;
      return;
    }
    const next = targets();
    let changed = false;
    for (const [tk, p] of next) {
      const old = prevTo?.get(tk);
      if (!old || Math.hypot(p[0] - old[0], p[1] - old[1]) < 0.05) continue;
      glides.set(tk, { from: glideFrom(glides.get(tk), old, t), t0: t, dur: glideMs });
      changed = true;
    }
    for (const tk of [...glides.keys()]) if (!next.has(tk)) { glides.delete(tk); changed = true; }
    prevTo = next;
    if (changed) { glidePxS = glideSpeed(); setGNow(t); kickAmb(); }
  });

  // ── ① 맥박: 신호·관찰 종목 중 최근 약 3시간 언급이 는 점. 주기 = 증가율
  const pulses = createMemo(() => {
    const h = hist(), out = new Map<string, { T: number; ph: number; sig: boolean; pct: number }>();
    if (!h || !n()) return out;
    const L = last();
    for (const tk of h.tickers) {
      const c = h.lv[tk]?.[L];
      if (c !== "s" && c !== "u" && c !== "w") continue;
      const r = growthRate(h.frames, h.m[tk], L), T = r ? pulsePeriod(r.pct) : 0;
      if (T > 0) out.set(tk, { T, ph: phaseOf(tk), sig: c !== "w", pct: r!.pct });
    }
    return out;
  });
  const [onScreen, setOnScreen] = createSignal(true);
  const [pNow, setPNow] = createSignal(0);
  const pulseOn = () => ambient() && pulses().size > 0;
  /** 맥박 세기 0~1 — 맥박 없는 점은 0 */
  const pulseOf = (tk: string) => {
    if (!pulseOn()) return 0;
    const q = pulses().get(tk);
    return q ? pulseWave(pNow() / 1000, q.T, q.ph) : 0;
  };

  // ── 상시 움직임 루프: 미끄러짐(1~15fps, 속도에 맞춰)·맥박(20fps) 중 필요한 것만, 쉴 땐 타이머로 잔다
  let ambRaf = 0, ambT: ReturnType<typeof setTimeout> | undefined, lastG = 0, lastP = 0;
  const stopAmb = () => { cancelAnimationFrame(ambRaf); ambRaf = 0; clearTimeout(ambT); };
  const ambTick = () => {
    ambRaf = 0;
    if (!alive || document.hidden || !onScreen()) return;
    const t = performance.now();
    let wait = Infinity;
    if (glides.size) {
      const step = 1000 / glideFps(glidePxS);
      if (t - lastG >= step - 2) {
        lastG = t;
        let ended = false;
        for (const [tk, g] of glides) { const to = prevTo?.get(tk); if (!to || glideAt(g, to, t).done) { glides.delete(tk); ended = true; } }
        if (ended) glidePxS = glideSpeed();
        setGNow(t);
      }
      if (glides.size) wait = Math.min(wait, 1000 / glideFps(glidePxS) - (t - lastG));
    }
    if (pulseOn()) {
      const step = 1000 / PULSE_FPS;
      if (t - lastP >= step - 2) { lastP = t; setPNow(t); }
      wait = Math.min(wait, step - (t - lastP));
    }
    if (wait === Infinity) return;
    if (wait > 60) ambT = setTimeout(() => { ambRaf = requestAnimationFrame(ambTick); }, wait - 20);
    else ambRaf = requestAnimationFrame(ambTick);
  };
  function kickAmb() {
    if (!alive || typeof document === "undefined" || document.hidden || ambRaf) return;
    clearTimeout(ambT);
    ambRaf = requestAnimationFrame(ambTick);
  }
  // 맥박 대상이 생기거나 지금 시각으로 돌아오면 루프를 깨운다
  createEffect(() => { if (pulseOn() && onScreen()) kickAmb(); });

  /** 지금 그릴 위치(보간) — rAF 마다 바뀐다. */
  const draw = createMemo(() => {
    const h = hist(), xy = XY(), gt = gNow();
    const out = new Map<string, { p: [number, number]; op: number; r: number; sig: boolean; lv: string | null; trail: string; tgt: XY | null }>();
    if (!h || !n()) return out;
    const i = i0(), j = Math.min(last(), i + 1), f = frac(), cur = pos(), reduced = ps().reduced;
    const gliding = f === 0 && i === last() && glides.size > 0;
    for (const tk of h.tickers) {
      const a = xy[tk][i], b = f > 0 ? xy[tk][j] : a;
      let { p, opacity } = f > 0 ? interp(a, b, f) : { p: a, opacity: a ? 1 : 0 };
      if (!p) continue;
      // 미끄러지는 중이면 목표(새 값) 대신 지금 지나는 자리에 그리고, 3px 넘게 남으면 목표에 점선 고리
      const g = gliding ? glides.get(tk) : undefined;
      let tgt: XY | null = null;
      if (g) {
        const to = p, q = glideAt(g, to, gt).p;
        p = q;
        if (Math.hypot(to[0] - q[0], to[1] - q[1]) > 3) tgt = to;
      }
      const lv = levelAt(h, tk, cur), sig = lv === "strong" || lv === "surge";
      const ma = h.m[tk][i], mb = h.m[tk][j], m = ma != null && mb != null ? ma + (mb - ma) * f : (ma ?? mb ?? 0);
      let trail = "";
      if (!reduced) {
        let pen = false;
        for (let k = Math.max(0, i - TRAIL + 1); k <= i; k++) {
          const q = k === i && g ? p : xy[tk][k];
          if (!q) { pen = false; continue; }
          trail += (pen ? "L" : "M") + q[0].toFixed(1) + "," + q[1].toFixed(1); pen = true;
        }
        if (pen && f > 0) trail += "L" + p[0].toFixed(1) + "," + p[1].toFixed(1);
      }
      out.set(tk, { p, op: opacity, r: sig ? Math.min(14, 3 + Math.sqrt(m) * 0.9) : 3.5, lv, sig, trail, tgt });
    }
    return out;
  });

  // 라벨 자리는 정수 시각에서 정하고(깜빡임 방지), 점이 움직이면 같은 간격으로 따라간다
  const pts = createMemo(() => {
    const s = scale(), h = hist(); if (!s || !h || !n()) return [];
    const i = pos();
    return h.tickers.flatMap(tk => {
      const m = h.m[tk][i], b = h.b[tk][i];
      if (m == null || b == null) return [];
      const lv = levelAt(h, tk, i), sig = lv === "strong" || lv === "surge";
      const isNew = i > 0 && h.m[tk][i - 1] == null;
      return [{ tk, m, x: s.x(b), y: s.y(m), r: sig ? Math.min(14, 3 + Math.sqrt(m) * 0.9) : 3.5, lv, sig, isNew, ratio: ratioOf(m, b, h.K) }];
    });
  });
  const labelAt = createMemo(() => {
    // 좁은 화면은 신호·선택 종목만 이름을 단다(관찰까지 달면 점을 덮는다).
    // 이름 붙은 점이 3개 미만이면 언급 상위에 흐린 이름을 더한다 (점검 D4)
    const narrow = box().W < 500;
    const cand = labelCands(pts(), sel(), narrow);
    const ids = new Set(cand.map(c => c.tk));
    return placeLabels(cand.map(p => ({ id: p.tk, x: p.x, y: p.y, r: p.r, prio: p.prio })), box(),
      { max: labelCap(box().W), blocked: statics()?.blocked ?? [],
        dots: pts().filter(p => p.sig || p.lv === "watch" || ids.has(p.tk)).map(p => ({ id: p.tk, x: p.x, y: p.y, r: p.r })) });
  });
  /** 흐린 이름(언급 상위 보충) 종목 */
  const faintLab = createMemo(() => new Set(labelCands(pts(), sel(), box().W < 500).filter(c => c.faint).map(c => c.tk)));
  const ptAt = createMemo(() => new Map(pts().map(p => [p.tk, p])));
  /** 라벨 위치 = 정수 시각 배치 + (보간 위치 − 정수 시각 위치) */
  const labelPos = (tk: string) => {
    const l = labelAt().get(tk), base = ptAt().get(tk), d = draw().get(tk);
    if (!l || !base || !d) return null;
    return { x: l.x + d.p[0] - base.x, y: l.y + d.p[1] - base.y, op: d.op };
  };

  /** 목록 숫자 카운트업: 직전 시각 값 → 지금 값 */
  const counted = (tk: string, m: number, ratio: number) => {
    const h = hist(), k = Math.min(1, (now() - countT0) / COUNT_MS);
    if (!h || k >= 1 || countFrom < 0 || ps().reduced) return { m, ratio };
    const m0 = h.m[tk]?.[countFrom], b0 = h.b[tk]?.[countFrom];
    if (m0 == null || b0 == null) return { m, ratio };
    const e = ease(k), r0 = ratioOf(m0, b0, h.K);
    return { m: m0 + (m - m0) * e, ratio: r0 + (ratio - r0) * e };
  };
  const listTk = createMemo(() => list().map(x => x.ticker));
  const listBy = createMemo(() => new Map(list().map(x => [x.ticker, x])));

  // ── 컨트롤
  const togglePlay = () => {
    const s = ps(); if (s.reduced || n() < 2) return;
    setToNow(false);
    if (s.playing) return setPs({ ...s, playing: false });
    setPs({ ...s, playing: true, pos: s.pos >= last() ? 0 : s.pos, follow: false });
    kick();
  };
  const seek = (v: number) => {
    setToNow(false);
    const s = ps(), pos = s.reduced ? Math.round(v) : v;
    setPs({ ...s, pos, playing: false, follow: pos >= last() });
  };
  /** 지금 시각을 보고 있나 — 단계·현재 가격처럼 '지금'에만 맞는 값을 보일지 */
  const atNow = () => ps().follow || toNow();
  createEffect(() => { if (ps().follow && toNow()) setToNow(false); });
  const toLatest = () => setPs({ ...ps(), pos: last(), playing: false, follow: true });

  const pick = (tk: string): MapPick => {
    const h = hist()!, i = pos(), m = h.m[tk]?.[i] ?? null, b = h.b[tk]?.[i] ?? null;
    return { ticker: tk, at: kstLabel(h.frames[i]).hm + " KST", now: atNow(), m, b, rank: h.r[tk]?.[i] ?? null, ratio: m != null && b != null ? ratioOf(m, b, h.K) : null };
  };
  const choose = (tk: string) => { setSel(tk); setSheet(true); props.sfx?.play("click"); };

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

  const at = () => (n() ? kstLabel(hist()!.frames[pos()], lang) : null);
  /** 지금 보는 프레임이 실시간(이력 뒤에 붙은 것)인가 */
  const isLiveFrame = () => !!base() && pos() >= base()!.frames.length;
  const tempBase = () => n() > 0 && hist()!.baseline[pos()]?.[0] === "24h";

  const lvCls = (l: string | null | undefined) => (l === "strong" ? "lv-s" : l === "surge" ? "lv-u" : l === "watch" ? "lv-w" : "");
  const fmtPct1 = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

  return (
    <div class="smap">
      <div class="sgrid">
        {/* 왼쪽: 지도 카드 — 이 카드의 높이가 오른쪽 목록 패널 높이를 정한다 (#211) */}
        <div class="mapcard ent" style={{ "--i": 1 }}>
          <div class="mh">
            <div class="seg smap-scope" role="group" aria-label={t("map.scope")}>
              <button type="button" aria-pressed={!smallOnly()} onClick={() => { props.sfx?.play("click"); pickScope(false); }}>{t("map.scopeAll")}</button>
              <button type="button" aria-pressed={smallOnly()} onClick={() => { props.sfx?.play("click"); pickScope(true); }}>{t("map.scopeSmall")}</button>
            </div>
            {props.badge?.()}
            <span class="sp" />
            <span class="smap-at">
              <Show when={liveInfo()?.checked} fallback={t("map.hourly")}>
                {t("map.live", {
                  checked: hms(liveInfo()!.checked), changed: hms(liveInfo()!.changed).slice(0, 5),
                  every: liveInfo()!.poll >= 120 ? t("map.everyMin", { n: Math.round(liveInfo()!.poll / 60) }) : t("map.everySec", { n: liveInfo()!.poll }),
                })}
              </Show>
            </span>
          </div>
          <Show when={n() > 1}>
            <div class="smap-player">
              <button type="button" class="pp" onClick={() => { props.sfx?.play("click"); togglePlay(); }} disabled={ps().reduced}
                aria-label={ps().playing ? t("map.pause") : t("map.play")} title={ps().reduced ? t("map.reduced") : ""}>
                <Show when={ps().playing} fallback={<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1 L12 7 L3 13 Z" fill="currentColor" /></svg>}>
                  <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><rect x="2" y="1" width="3.5" height="12" fill="currentColor" /><rect x="8.5" y="1" width="3.5" height="12" fill="currentColor" /></svg>
                </Show>
              </button>
              <div class="clock"><b>{at()?.hm}</b><small>{at()?.day} KST{isLiveFrame() ? t("map.liveTag") : ""}</small></div>
              <select class="spd" aria-label={t("map.speed")} disabled={ps().reduced} value={String(ps().speed)}
                onChange={(e) => setPs({ ...ps(), speed: Number(e.currentTarget.value) as Speed })}>
                <option value="0.5">0.5×</option><option value="1">1×</option><option value="2">2×</option><option value="4">4×</option>
              </select>
              <input type="range" class="sl" min="0" max={last()} step={ps().reduced ? 1 : 0.01} value={ps().pos}
                aria-label={t("map.time")} aria-valuetext={at() ? `${at()!.day} ${at()!.hm}` : ""}
                onInput={(e) => seek(Number(e.currentTarget.value))} />
              <button type="button" class="live-btn" classList={{ on: ps().follow }} onClick={toLatest} disabled={ps().follow}>{t("map.latest")}</button>
            </div>
          </Show>
          <p class="smap-sub">{t("map.sub")}{tempBase() ? t("map.tempBase") : ""}</p>
          <section class="smap-left" ref={wrap}>
            <Show when={hist() && n() > 0 && scale()} fallback={
              <div class="smap-empty" style={{ height: `${box().H}px` }}>
                {err() || (hist() ? t("map.noHistory") : <span class="smap-skel" aria-label={t("common.loading")} />)}
              </div>
            }>
              <svg class="smap-svg" viewBox={`0 0 ${box().W} ${box().H}`} width={box().W} height={box().H}
                role="group" aria-label={t("map.aria")}>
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
                  <text class="axis" x={scale()!.X1} y={box().H - 4} text-anchor="end">{t("map.axisX")}</text>
                  <text class="axis" x={scale()!.X0 + 4} y={scale()!.Y1 + 10}>{t("map.axisY")}</text>
                </g>
                {/* 6시간 자취 — 등급 색 */}
                <g>
                  <For each={hist()!.tickers}>{(tk) => {
                    const d = () => draw().get(tk);
                    return <Show when={d()?.trail}>
                      <path class={`trail ${d()!.sig ? lvCls(d()!.lv) : "q"}`} d={d()!.trail} style={{ opacity: d()!.op }} />
                    </Show>;
                  }}</For>
                </g>
                <g>
                  <For each={hist()!.tickers}>{(tk) => {
                    const d = () => draw().get(tk);
                    return <Show when={d()?.tgt}>
                      <circle class="tgt" cx={d()!.tgt![0]} cy={d()!.tgt![1]} r={Math.max(d()!.r + 3, 7)} />
                    </Show>;
                  }}</For>
                </g>
                <g>
                  <For each={ripples()}>{(r) => {
                    const d = () => draw().get(r.tk), k = () => Math.min(1, Math.max(0, (now() - r.t0) / RIPPLE_MS));
                    return <Show when={d()}>
                      <circle class="ripple" cx={d()!.p[0]} cy={d()!.p[1]} r={6 + 34 * k()} style={{ opacity: 1 - k(), "stroke-width": 3 * (1 - k()) + 0.5 }} />
                    </Show>;
                  }}</For>
                </g>
                <g>
                  <For each={hist()!.tickers}>{(tk) => {
                    const d = () => draw().get(tk);
                    return <Show when={d()}>
                      <g class="pt-g" onClick={() => choose(tk)} style={{ opacity: d()!.op }}
                        tabindex="0" role="button" aria-label={t("map.detail", { tk })}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(tk); } }}>
                        <circle class="hit" cx={d()!.p[0]} cy={d()!.p[1]} r={Math.max(d()!.r, 11)} />
                        {/* 맥박: 퍼지지 않고 제자리에서 밝아졌다 어두워진다 — ×3 진입 파동(퍼지는 고리)과 구별 */}
                        <Show when={pulseOn() && pulses().get(tk)}>{(q) =>
                          <circle class={`halo ${lvCls(d()!.lv)}`} cx={d()!.p[0]} cy={d()!.p[1]} r={d()!.r + 3 + 2.5 * pulseOf(tk)}
                            style={{ opacity: pulseOf(tk) * (q().sig ? 0.3 : 0.16) }} />
                        }</Show>
                        <circle class={`pt ${lvCls(d()!.lv)}`} classList={{ q: !d()!.sig, w: d()!.lv === "watch", sel: tk === sel() }} cx={d()!.p[0]} cy={d()!.p[1]} r={d()!.r * (1 + 0.12 * pulseOf(tk))}>
                          <title>{tk}{pulses().get(tk) ? t("map.pulse", { pct: pulses().get(tk)!.pct.toFixed(1) }) : ""}</title>
                        </circle>
                      </g>
                    </Show>;
                  }}</For>
                </g>
                <g>
                  <For each={hist()!.tickers}>{(tk) => {
                    const l = () => labelPos(tk), p = () => ptAt().get(tk);
                    return <Show when={l()}>
                      <text classList={{ lab: true, q: !p()?.sig, faint: faintLab().has(tk) }} x={l()!.x} y={l()!.y} style={{ opacity: l()!.op }}>{tk}</text>
                      <Show when={p()?.isNew && p()?.sig}><text class="newtag" x={l()!.x} y={l()!.y - 13} style={{ opacity: l()!.op }}>NEW</text></Show>
                    </Show>;
                  }}</For>
                </g>
              </svg>
            </Show>
          </section>
          <div class="legend">
            <span><i style={{ background: "var(--pink)" }} />{lv("strong")} {stars("strong")}</span>
            <span><i style={{ background: "var(--pur)" }} />{lv("surge")} {stars("surge")}</span>
            <span><i style={{ background: "var(--yel)" }} />{lv("watch")} {stars("watch")}</span>
            <span>{t("map.legendTrail")}</span>
          </div>
        </div>

        {/* 오른쪽: 지금 신호 — 지도 카드와 같은 높이, 넘치면 안에서 스크롤 (#211 오너 요청) */}
        <aside class="sig-panel ent" style={{ "--i": 2 }}>
          <div class="sig-panel-in">
            <div class="mh">
              <h3 class="h3">{atNow() ? t("map.now") : t("map.at", { hm: at()?.hm ?? "" })}</h3>
              <span class="cnt">{hist() ? t("map.count", { n: list().length }) : ""}</span>
              <span class="sp" />
              <Show when={atNow() && liveInfo()?.checked}><span class="live live-pulse">Live</span></Show>
            </div>
            <ul class="sig-scroll" tabindex="0" aria-label={t("map.listAria")}>
              <Show when={list().length} fallback={
                <li class="smap-none">{hist() && n() ? t("map.none") : ""}</li>
              }>
                <For each={listTk()}>{(tk) => {
                  const it = () => listBy().get(tk)!, inf = () => info().get(tk);
                  const c = () => counted(tk, it().m, it().ratio);
                  return (
                    <li>
                      <button type="button" class={`pc lv-${it().level}`} classList={{ sel: sel() === tk, flash: flash().has(tk) }} onClick={() => choose(tk)}>
                        <span class="tk">{tk}</span>
                        <span class="x">×{c().ratio.toFixed(1)}</span>
                        <span class="nm">{inf()?.name ?? ""}</span>
                        <span class="rw">
                          <span class="stars" aria-hidden="true">{stars(it().level)}</span>
                          <b class="lvt">{lv(it().level)}</b>
                          <Show when={inf() && atNow()}><span class="stg" title={stageDesc(lang, inf()!.stage)}>{stageName(lang, inf()!.stage)}</span></Show>
                          <span>{t("map.rowM", { m: Math.round(c().m), b: fmtB(it().b) })}</span>
                          <Show when={inf() && atNow() && inf()!.price != null}>
                            <span>{fmtPrice(inf()!.price!)}<Show when={inf()!.price_session && inf()!.price_session !== "regular"}><span class="sig-flag">{sessionTag(lang, inf()!.price_session!)}</span></Show></span>
                            <Show when={inf()!.p1 != null}><span class={inf()!.p1! > 0 ? "up" : inf()!.p1! < 0 ? "down" : ""}>{t("map.p1", { v: fmtPct1(inf()!.p1!) })}</span></Show>
                          </Show>
                        </span>
                        <Show when={inf()?.news_title}><span class="news">{inf()!.news_title}</span></Show>
                      </button>
                    </li>
                  );
                }}</For>
              </Show>
            </ul>
          </div>
        </aside>
      </div>

      <Show when={det()}>
        <div class="smap-det" classList={{ open: sheet() }} role="region" aria-label={t("map.detail", { tk: det()!.tk })}>
          <div class="hd">
            <span class="k">{t("map.selected")}</span>
            <b>{det()!.tk}</b>
            <span class="nm">{det()!.inf?.name ?? ""}</span>
            <span class="x">{det()!.p.ratio != null ? `×${det()!.p.ratio!.toFixed(1)}` : "—"}</span>
            <button type="button" class="close" aria-label={t("common.close")} onClick={() => setSheet(false)}>&times;</button>
          </div>
          <div>
            <div class="cap">{det()!.p.m != null
              ? t("map.detM", { m: det()!.p.m!, b: fmtB(det()!.p.b!) }) + (det()!.p.rank != null ? t("map.redditRank", { n: det()!.p.rank! }) : "") + (det()!.lv ? ` · ${lv(det()!.lv!)}` : "")
              : t("map.offList")}
              <Show when={det()!.inf && atNow()}>{" · "}<span title={stageDesc(lang, det()!.inf!.stage)}>{stageName(lang, det()!.inf!.stage)}</span></Show>
            </div>
            <svg class="spark" viewBox="0 0 360 110" aria-label={t("map.spark", { tk: det()!.tk })}>
              <path class="ln-k" d={det()!.sp.k} /><path class="ln-b" d={det()!.sp.b} /><path class="ln-m" d={det()!.sp.m} />
              <line class="head" x1={det()!.sp.sx(ps().pos)} x2={det()!.sp.sx(ps().pos)} y1="0" y2="110" />
            </svg>
            <div class="cap">{t("map.sparkCap", { n: base()?.frames.length ?? 0 })}{lives().length ? t("map.sparkLive") : ""}</div>
          </div>
          <div>
            <div class="px">
              <span class="lbl">{atNow() ? t("map.priceNow") : t("map.priceAt")}</span>
              <Show when={det()!.inf && det()!.inf!.price != null} fallback={<span class="dim">{det()!.inf ? t("map.noQuote") : t("map.checkDetail", { why: props.sigNote?.() || t("map.offSignals") })}</span>}>
                <b>{fmtPrice(det()!.inf!.price!)}</b>
                <Show when={det()!.inf!.price_session && det()!.inf!.price_session !== "regular"}>
                  <span class="sig-flag">{sessionTag(lang, det()!.inf!.price_session!)}</span></Show>
                <Show when={det()!.inf!.p1 != null}>
                  <span class="dim">{t("map.p1", { v: fmtPct1(det()!.inf!.p1!) })}</span></Show>
              </Show>
            </div>
            <Show when={sparkFor(det()!.tk)} fallback={<div class="pxl-empty">{t("map.priceLoading")}</div>}>
              <Show when={sparkFor(det()!.tk)!.length >= 2} fallback={<div class="pxl-empty">{t("map.noPrice")}</div>}>
                <svg class="pxl" viewBox="0 0 360 56" preserveAspectRatio="none" aria-label={t("map.pxAria", { tk: det()!.tk })}>
                  <path d={linePath(sparkFor(det()!.tk)!, 360, 56)} />
                </svg>
                <div class="cap">{t("map.pxCap", { n: sparkFor(det()!.tk)!.length, lo: fmtPrice(Math.min(...sparkFor(det()!.tk)!)), hi: fmtPrice(Math.max(...sparkFor(det()!.tk)!)) })}</div>
              </Show>
            </Show>
          </div>
          <button type="button" class="open" onClick={() => props.onOpen(det()!.p, det()!.inf)}>{t("map.open")}</button>
        </div>
      </Show>
      <p class="smap-warn">{t("map.warn")}</p>
    </div>
  );
}
