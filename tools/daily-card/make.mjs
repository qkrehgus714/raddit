#!/usr/bin/env node
/**
 * 그날 레딧 언급 급증 상위 종목의 카드 이미지(card.png)와 문구(post.txt)를 만든다 (#241).
 * 게시는 하지 않는다. 사용법과 종료 코드는 README.md.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { buildHtml, buildText, coverage, pickItems, prepareSeries } from "./card.mjs";

/** 만들지 않는 편이 맞는 날 — 오류(1)와 구분한다 */
const EXIT_SKIP = 3;
const DAYS = 7;
const MIN_COVERAGE = 0.5;
const MAX_AGE_SEC = 3 * 3600;

const { values: o } = parseArgs({ options: {
  base: { type: "string", default: process.env.RADDIT_BASE ?? "https://raddit-app.duckdns.org" },
  // 카드·문구에 찍히는 주소. --base 를 비공개 서버로 바꿔도 그 주소가 새지 않게 따로 둔다
  site: { type: "string", default: "https://raddit-app.duckdns.org" },
  out: { type: "string", default: "daily-card-out" },
  ticker: { type: "string" },
  until: { type: "string" },
  force: { type: "boolean", default: false },
  chrome: { type: "string", default: process.env.CHROME_PATH },
} });

class Skip extends Error {}
function skip(msg) {
  if (!o.force) throw new Skip(msg);
  console.error(`경고(--force): ${msg}`);
}

async function api(path) {
  const { RADDIT_USER: u, RADDIT_PASSWORD: p } = process.env;
  const headers = u && p ? { authorization: `Basic ${Buffer.from(`${u}:${p}`).toString("base64")}` } : {};
  const res = await fetch(new URL(path, o.base), { headers, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
  return res.json();
}

function findChrome() {
  const found = [o.chrome,
    "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p => p && existsSync(p));
  if (!found) throw new Error("Chrome 을 찾지 못했습니다. --chrome 또는 CHROME_PATH 로 지정하세요.");
  return found;
}

/** 1200x675 를 2배로 — 2400x1350 PNG */
async function render(html, png) {
  const dir = await mkdtemp(join(tmpdir(), "daily-card-"));
  try {
    const page = join(dir, "card.html");
    await writeFile(page, html);
    await rm(png, { force: true });
    await promisify(execFile)(findChrome(), ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
      `--user-data-dir=${join(dir, "profile")}`, "--window-size=1200,675", "--force-device-scale-factor=2",
      "--virtual-time-budget=5000", `--screenshot=${png}`, pathToFileURL(page).href], { timeout: 60_000 });
    const head = await readFile(png);
    const size = `${head.readUInt32BE(16)}x${head.readUInt32BE(20)}`;
    if (size !== "2400x1350") throw new Error(`이미지 크기가 다릅니다: ${size}`);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

async function main() {
  const untilSec = o.until ? Math.floor(Date.parse(o.until) / 1000) : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(untilSec)) throw new Error("--until 은 ISO 시각이어야 합니다.");
  if (o.until && !o.ticker) throw new Error("--until 은 --ticker 와 함께 씁니다 (지난 시각의 순위는 저장돼 있지 않음).");

  let items;
  if (o.ticker) {
    items = [{ ticker: o.ticker.toUpperCase(), name: "" }];
  } else {
    items = pickItems((await api("/api/signals")).items);
    if (!items.length) throw new Skip("조건에 맞는 급증 종목이 없습니다.");
  }

  const points = prepareSeries(await api(`/api/mention-series?ticker=${encodeURIComponent(items[0].ticker)}`), untilSec, DAYS);
  const cov = coverage(points, DAYS);
  if (cov < MIN_COVERAGE) skip(`최근 ${DAYS}일 이력이 ${Math.round(cov * 100)}%뿐입니다.`);
  const lastTs = points.at(-1)?.t ?? 0;
  if (untilSec - lastTs > MAX_AGE_SEC) skip("언급 이력이 3시간 넘게 갱신되지 않았습니다.");

  if (o.ticker) {
    // 한 종목 지정: 신호 판정이 아니라 그 시각 저장값을 그대로 쓴다
    const p = points.at(-1);
    if (p?.m == null || p.b == null) throw new Error(`${items[0].ticker} 는 그 시각 언급 목록에 없습니다.`);
    Object.assign(items[0], { mentions: p.m, baseline: p.b, baseline_src: "7d" });
  } else {
    points.push({ t: untilSec, m: items[0].mentions, b: items[0].baseline });
  }

  const out = resolve(o.out);
  await mkdir(out, { recursive: true });
  const host = new URL(o.site).host;
  const text = buildText(items, { at: untilSec * 1000, url: `https://${host}/?utm_source=x&lang=en` });
  await render(buildHtml(items, points, { at: untilSec * 1000, days: DAYS, host }), join(out, "card.png"));
  await writeFile(join(out, "post.txt"), `${text}\n`);
  console.log(`${join(out, "card.png")}\n${join(out, "post.txt")}\n\n${text}`);
}

// process.exit 는 Windows 에서 fetch 정리 중 비정상 종료(127)를 내므로 exitCode 만 정한다
main().catch(e => {
  console.error(e instanceof Skip ? `건너뜀: ${e.message}` : `오류: ${e.message}`);
  process.exitCode = e instanceof Skip ? EXIT_SKIP : 1;
});
