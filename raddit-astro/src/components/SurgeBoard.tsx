/**
 * 첫 화면 맨 위 "지금 급증한 종목". 신호 폴러가 낸 값을 그대로 보여 주고, 옆에 관련 소식 한 줄을 붙인다.
 * 급증이 적으면 적은 대로 둔다.
 */
import { createComputed, createEffect, createMemo, For, Show, type JSX } from "solid-js";
import { monthDay, timeLabel, tzLabel } from "../lib/displayTime";
import { sessionTag, type PriceSession } from "../lib/format";
import { fmtInt, makeT, timeAgo, type Lang, type MsgKey } from "../lib/i18n";
import { flipCapture, flipPlay } from "../lib/motion";
import type { RelatedState } from "../lib/relatedNews";
import { boardBasis, boardSurges } from "../lib/surgeBoard";

export interface SurgeRow {
  ticker: string; name: string | null; level: string; mentions: number; baseline: number; ratio: number;
  p1: number | null; price_session?: PriceSession | null; flags: string[]; related?: RelatedState;
}

export default function SurgeBoard(p: {
  lang: Lang;
  rows: () => SurgeRow[];
  mode: () => string | null;
  sourceId: () => string | null;
  loading: () => boolean;
  failed: () => boolean;
  onOpen: (ticker: string) => void;
  onMore: () => void;
  badge: () => JSX.Element;
  help: () => JSX.Element;
  num: (o: { v: string; k?: string; flash?: boolean }) => JSX.Element;
}) {
  const t = makeT(p.lang);
  const board = createMemo(() => boardSurges(p.rows()));
  const basis = () => boardBasis(p.sourceId(), p.mode());
  // 종목 이름으로 행을 잡아 둔다 — 새로고침해도 같은 행이 남아 숫자가 구르고 순서가 미끄러진다
  const tickers = createMemo(() => board().top.map(r => r.ticker), [], { equals: (a, b) => a.join() === b.join() });
  const byTicker = createMemo(() => new Map(board().top.map(r => [r.ticker, r])));

  let ref: HTMLDivElement | undefined;
  let before = new Map<string, number>();
  createComputed(() => { tickers(); before = flipCapture(ref); });
  createEffect(() => { tickers(); flipPlay(ref, before); });

  /** 평균은 1보다 작을 수 있어 "0회"로 적지 않는다. 24시간 전 값은 원래 정수다 */
  const base = (b: number) => (basis() !== "day" && b > 0 && b < 0.95 ? b.toFixed(1) : fmtInt(p.lang, Math.round(b)));

  const Related = (q: { r: () => RelatedState | undefined }) => (
    <Show when={q.r()?.item} keyed fallback={
      <span class="sb-none">{t(q.r()?.status === "none" ? "sb.none" : q.r()?.status === "error" ? "sb.newsFailed" : "sb.checking")}</span>
    }>{(n) => {
      const text = n.kind === "news" ? n.title! : [t("sb.filing", { form: n.form! }), n.item ? t(`sec.${n.item}` as MsgKey) : ""].filter(Boolean).join(" · ");
      const at = n.ts != null ? timeLabel(n.ts, p.lang) : null;
      const day = n.date ? monthDay(Date.parse(`${n.date}T17:00:00Z`) / 1000, p.lang) : "";
      return (
        <span class="sb-src">
          <a href={n.url} target="_blank" rel="noopener noreferrer" title={text} lang={n.kind === "news" ? "en" : undefined} onClick={(e) => e.stopPropagation()}>{text}</a>
          <small title={at ? `${at.day} ${at.hm} ${tzLabel(p.lang)}` : undefined}>{n.source} · {n.ts != null ? timeAgo(p.lang, n.ts) : day}</small>
        </span>
      );
    }}</Show>
  );

  return (
    <section class="sb card ent" style={{ "--i": 2 }} aria-labelledby="sb-title">
      <div class="sb-h">
        <h2 id="sb-title">{t("sb.title")}<Show when={board().total > 0}><span class="sb-n">{p.num({ v: String(board().total) })}</span></Show></h2>
        {p.help()}
        {p.badge()}
      </div>
      <p class="sb-sub">{p.loading() ? "\u00a0" : t(basis() === "usual" ? "sb.sub" : basis() === "day" ? "sb.subDay" : "sb.subTradestie")}</p>
      <Show when={tickers().length} fallback={
        <p class="sb-empty">{p.failed() ? t("sig.loadFailed") : p.loading() ? t("common.loading")
          : board().words ? t("sb.onlyWords", { n: board().words })
          : t("sb.empty") + (board().watch ? " " + t("sb.emptyWatch", { n: board().watch }) : "")}</p>
      }>
        <div class="sb-rows" ref={ref} role="list">
          <For each={tickers()}>{(tk) => {
            // 목록에서 빠지는 순간에도 마지막 값을 들고 있어야 한다
            const r = createMemo<SurgeRow>((prev) => byTicker().get(tk) ?? prev, byTicker().get(tk)!);
            return (
              <div class="sb-r" role="listitem" data-k={tk} onClick={() => p.onOpen(tk)}>
                <div class="sb-who">
                  <button type="button" class="sb-tk" aria-label={t("sb.open", { tk })} onClick={(e) => { e.stopPropagation(); p.onOpen(tk); }}>{tk}</button>
                  <span class="sb-nm">{r().name ?? ""}</span>
                </div>
                <div class="sb-x" title={t("sb.ratioTitle")}><b>×{p.num({ v: r().ratio.toFixed(1), k: `sb:${tk}:x` })}</b></div>
                <div class="sb-m"><b>{p.num({ v: fmtInt(p.lang, r().mentions), k: `sb:${tk}:m`, flash: true })}</b> {t(basis() === "tradestie" ? "sb.today" : "sb.mentions")}
                  <small>{t(basis() === "usual" ? "sb.was" : basis() === "day" ? "sb.wasDay" : "sb.wasTradestie", { n: base(r().baseline) })}</small></div>
                <div class="sb-p">
                  <span class={`pill ${!r().p1 ? "flat" : r().p1! > 0 ? "up" : "down"}`}>{r().p1 == null ? "–" : `${r().p1! > 0 ? "+" : ""}${r().p1!.toFixed(1)}%`}</span>
                  <Show when={r().p1 != null && r().price_session && r().price_session !== "regular"}><small title={t("sig.extTitle")}>{sessionTag(p.lang, r().price_session!)}</small></Show>
                </div>
                <div class="sb-w"><span class="sb-lab">{t("sb.related")}</span><Related r={() => r().related} /></div>
              </div>
            );
          }}</For>
        </div>
      </Show>
      <div class="sb-f">
        <Show when={tickers().length}>
          <p><Show when={board().words}>{t("sb.words", { n: board().words })}<br /></Show>{t("sb.caveat")}</p>
        </Show>
        <button type="button" class="btn sb-more" onClick={p.onMore}>{t("sb.more")}</button>
      </div>
    </section>
  );
}
