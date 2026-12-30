/**
 * 일일 언급 급증 카드 (#241) — 고르기·시계열 정리·문구·HTML. 네트워크·파일은 make.mjs 가 맡는다.
 * 공개 게시용이라 가격·등락률·방향은 넣지 않는다. 언급 수와 평소 수준만 보여준다.
 */
export const RULES = {
  /** 24시간 언급이 이보다 적으면 배수가 커도 뺀다 */
  MIN_MENTIONS: 20,
  /** 저가주는 홍보 글이 시세조종처럼 보일 수 있어 뺀다 */
  MIN_PRICE: 5,
  LEVELS: ["strong", "surge"],
  SKIP_FLAGS: ["etf", "word_ticker"],
  /** 정시 스냅샷 간격이 이보다 벌어지면 수집 공백 — 선을 잇지 않는다 */
  GAP_SEC: 2 * 3600,
  TEXT_MAX: 280,
  URL_LEN: 23,
};

const ET = "America/New_York";
const fmt = (ms, o) => new Intl.DateTimeFormat("en-US", { timeZone: ET, ...o }).format(new Date(ms));
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const num = v => (v >= 10 ? String(Math.round(v)) : String(Math.round(v * 10) / 10));
const usualLabel = it => (it.baseline_src === "24h" ? "day before" : "usual");

export function pickItems(items, max = 5) {
  const seen = new Set();
  return items
    .filter(i => RULES.LEVELS.includes(i.level) && i.mentions >= RULES.MIN_MENTIONS
      && i.price != null && i.price >= RULES.MIN_PRICE
      && !(i.flags ?? []).some(f => RULES.SKIP_FLAGS.includes(f)))
    .sort((a, b) => b.ratio - a.ratio || b.mentions - a.mentions)
    .filter(i => {
      const k = (i.name || i.ticker).toLowerCase();
      return seen.has(k) ? false : seen.add(k);
    })
    .slice(0, max);
}

/** (until - days, until] 구간의 점. 목록 밖이던 시각은 m 이 null 이다. */
export function prepareSeries(series, untilSec, days) {
  const from = untilSec - days * 86_400;
  return series.t.map((t, i) => ({ t, m: series.m[i], b: series.b[i] })).filter(p => p.t > from && p.t <= untilSec);
}

export function coverage(points, days) {
  return Math.min(1, points.length / (days * 24));
}

export function segments(points, key) {
  const out = [];
  let cur = [];
  let prev = null;
  for (const p of points) {
    if (p[key] == null) { if (cur.length) out.push(cur); cur = []; prev = null; continue; }
    if (prev != null && p.t - prev > RULES.GAP_SEC) { out.push(cur); cur = []; }
    cur.push(p);
    prev = p.t;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** X 기준 길이 — 링크는 길이와 상관없이 23자 */
export function textLength(text) {
  return [...text.replace(/https?:\/\/\S+/g, "x".repeat(RULES.URL_LEN))].length;
}

/** @param {{at:number,url:string}} o at 은 ms */
export function buildText(items, { at, url }) {
  const head = `Reddit mention surges, ${fmt(at, { month: "short", day: "numeric" })} (last 24h)`;
  const foot = `Mentions show attention, not direction. Not financial advice.\n${url}`;
  for (let n = items.length; n > 0; n--) {
    const rows = items.slice(0, n).map(i => `${i.ticker}: ${i.mentions} mentions (${usualLabel(i)} ${num(i.baseline)})`);
    const text = [head, rows.join("\n"), foot].join("\n\n");
    if (textLength(text) <= RULES.TEXT_MAX) return text;
  }
  throw new Error("문구가 280자를 넘습니다.");
}

function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(Math.max(v, 1)));
  return [1, 2, 4, 5, 10].map(k => k * p).find(x => x >= v) ?? 10 * p;
}

function chartSvg(points, untilSec, days, W, H, label) {
  const L = 48, R = 96, T = 14, B = 34;
  const from = untilSec - days * 86_400;
  const max = niceMax(Math.max(4, ...points.map(p => Math.max(p.m ?? 0, p.b ?? 0))) * 1.05);
  const x = t => L + ((t - from) / (untilSec - from)) * (W - L - R);
  const y = v => H - B - (v / max) * (H - T - B);
  const path = seg => seg.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join("");
  const line = (key, cls) => segments(points, key)
    .map(s => `<path class="${cls}" d="${path(s.map(p => ({ t: p.t, v: p[key] })))}"/>`).join("");
  const grid = [0, 0.5, 1].map(f => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(max * f)}" y2="${y(max * f)}"/>`
    + `<text class="ax" x="${L - 8}" y="${y(max * f) + 5}" text-anchor="end">${num(max * f)}</text>`).join("");
  // 미국 동부 자정마다 날짜 (정시만 훑으므로 서머타임에도 맞다)
  let ticks = "";
  for (let t = Math.ceil(from / 3600) * 3600; t <= untilSec; t += 3600) {
    if (fmt(t * 1000, { hour: "numeric", hourCycle: "h23" }) !== "00") continue;
    if (x(t) > W - R - 20) continue;
    ticks += `<text class="ax" x="${x(t)}" y="${H - 8}" text-anchor="middle">${esc(fmt(t * 1000, { month: "short", day: "numeric" }))}</text>`;
  }
  // 수집 공백 — 창 시작부터 첫 점까지도 포함
  let gaps = "", prev = from;
  for (const p of [...points, { t: untilSec }]) {
    if (p.t - prev > RULES.GAP_SEC) {
      const a = x(prev), w = x(p.t) - a;
      gaps += `<rect class="gap" x="${a}" y="${T}" width="${w}" height="${H - T - B}"/>`;
      if (w > 70) gaps += `<text class="ax" x="${a + w / 2}" y="${T + 20}" text-anchor="middle">no data</text>`;
    }
    prev = p.t;
  }
  const last = points.findLast(p => p.m != null);
  let end = "";
  if (last) {
    const ym = y(last.m);
    // 두 라벨이 겹치지 않게 26px 띄우되, 평소가 더 높으면 위쪽에 둔다
    const yb = last.b == null ? null : last.b > last.m ? Math.min(y(last.b), ym - 26) : Math.max(y(last.b), ym + 26);
    end = `<circle class="dot" cx="${x(last.t)}" cy="${ym}" r="5"/><text class="end" x="${x(last.t) + 11}" y="${ym + 7}">${num(last.m)}</text>`
      + (yb == null ? "" : `<text class="ax" x="${x(last.t) + 11}" y="${yb + 4}">${esc(label)}</text>`);
  }
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${gaps}${grid}${ticks}${line("b", "usual")}${line("m", "men")}${end}</svg>`;
}

/** items[0] 의 차트를 크게, 나머지는 오른쪽 목록. at 은 ms */
export function buildHtml(items, points, { at, days, host }) {
  const [top, ...rest] = items;
  const label = usualLabel(top);
  const chartW = rest.length ? 716 : 1080;
  const list = rest.length ? `<aside><h2>Also surging</h2>${rest.map(i => `<div class="row"><b>${esc(i.ticker)}</b>`
    + `<span><em>${num(i.mentions)}</em> mentions<small>${usualLabel(i)} ${num(i.baseline)}</small></span></div>`).join("")}</aside>` : "";
  return `<!doctype html><html lang="en"><meta charset="utf-8"><style>
@import url("https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@400;600;800&display=swap");
*{box-sizing:border-box;margin:0}html,body{width:1200px;height:675px;overflow:hidden}
body{background:#faf9f6;color:#1c1a14;font-family:"Bricolage Grotesque","Segoe UI",system-ui,sans-serif;padding:30px 36px;display:flex;flex-direction:column;gap:18px}
header,footer{display:flex;justify-content:space-between;align-items:baseline}
h1{font-size:30px;font-weight:800}header span,footer{font-size:17px;color:#5c574b}
main{flex:1;display:flex;gap:20px;min-height:0}
section,aside{background:#fff;border:2px solid #1c1a14;border-radius:18px;padding:20px 22px}
section{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:space-between}
aside{width:328px;display:flex;flex-direction:column}
.t{display:flex;align-items:baseline;gap:14px;white-space:nowrap}.t b{font-size:46px;font-weight:800;line-height:1}
.t span{font-size:19px;color:#5c574b;overflow:hidden;text-overflow:ellipsis}
.big{font-size:23px;margin-top:8px}.big b{font-weight:800}
.key{display:flex;gap:22px;font-size:16px;color:#5c574b;margin-top:10px}.key i{display:inline-block;width:26px;margin-right:8px;vertical-align:middle;border-top:3px solid #a06b0a}.key i.u{border-top:2px dashed #756f60}
h2{font-size:19px;font-weight:600;margin-bottom:4px}
.row{flex:1;max-height:104px;display:flex;justify-content:space-between;align-items:center;border-top:1px solid #e8e4da}
.row b{font-size:28px;font-weight:800}.row span{text-align:right;font-size:17px}.row em{font-style:normal;font-weight:800;font-size:22px}.row small{display:block;font-size:15px;color:#5c574b}
.grid{stroke:#e8e4da}.ax{fill:#5c574b;font-size:15px}.gap{fill:#efebe2}
.men{fill:none;stroke:#a06b0a;stroke-width:3;stroke-linejoin:round;stroke-linecap:round}.usual{fill:none;stroke:#756f60;stroke-width:2;stroke-dasharray:6 5}
.dot{fill:#a06b0a;stroke:#fff;stroke-width:2}.end{fill:#1c1a14;font-size:22px;font-weight:800}
</style><body>
<header><h1>Reddit mention surges</h1><span>${esc(fmt(at, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }))} ET</span></header>
<main><section><div><div class="t"><b>${esc(top.ticker)}</b><span>${esc(top.name ?? "")}</span></div>
<p class="big"><b>${num(top.mentions)}</b> mentions in 24h, ${label} <b>${num(top.baseline)}</b></p>
<div class="key"><span><i></i>Mentions, rolling 24h</span><span><i class="u"></i>${label === "usual" ? "Usual level" : "Reference level"}</span></div></div>
${chartSvg(points, Math.floor(at / 1000), days, chartW, 346, label)}</section>${list}</main>
<footer><span>Mentions show attention, not direction. Not financial advice.</span><span>Data: ApeWisdom · ${esc(host)}</span></footer>
</body></html>`;
}
