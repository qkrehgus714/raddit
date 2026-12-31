/**
 * Bluesky 종목 언급 수집. 기본은 꺼짐(`BSKY_COLLECT=1` 일 때만). 화면에는 아직 쓰지 않는다.
 *
 * 공식 공개 스트림(Jetstream v1, 로그인 없음)에서 새 글을 받는다. 재시작하면 wakeOnBoot 의
 * 자기 요청이 미들웨어를 깨워 방문자 없이도 켜지고, 저장해 둔 위치부터 이어 받는다.
 * 설계: docs/superpowers/specs/2026-12-31-bluesky-collect-design.md
 */
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";
import { loadSqlite } from "./db";
import { parseSymbols, readEvent } from "./bskyParse";
import { bskyHealth, BskyStore, type BskyHealth } from "./bskyStore";

export const BSKY = {
  HOSTS: ["jetstream2.us-east.bsky.network", "jetstream1.us-west.bsky.network"],
  RETRY_MS: 2_000,
  RETRY_MAX_MS: 60_000,
  /** 이만큼 연달아 실패하면 다른 서버로 */
  SWITCH_AFTER: 3,
  /** 서버마다 시각이 조금 달라 바꿀 때는 겹쳐 받는다. 같은 글은 두 번 세지 않는다 */
  SWITCH_OVERLAP_US: 5_000_000,
  SILENT_MS: 60_000,
  FLUSH_MS: 60_000,
  /** 실시간보다 이만큼 늦으면 밀린 것을 받는 중이다. BURST 건마다 쉬어 웹 응답을 막지 않는다 */
  BEHIND_MS: 120_000,
  BURST: 20_000,
  BURST_REST_MS: 3_000,
  SYMBOLS_URL: "https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt",
  SYMBOLS_TTL_MS: 24 * 3_600_000,
  SYMBOLS_RETRY_MS: 300_000,
} as const;

export function bskyEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.BSKY_COLLECT === "1";
}

async function fetchSymbols(): Promise<Set<string>> {
  const res = await fetch(BSKY.SYMBOLS_URL, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`상장 목록 응답 ${res.status}`);
  return parseSymbols(await res.text());
}

/** 상장 명단. 하루 한 번 새로 받고, 못 받으면 지난 명단으로 버틴다. */
export async function loadSymbols(store: BskyStore, get: () => Promise<Set<string>> = fetchSymbols): Promise<Set<string>> {
  const saved = store.meta("symbols") as string | null;
  if (saved && Date.now() - Number(store.meta("symbols_at")) < BSKY.SYMBOLS_TTL_MS) return new Set(saved.split(" "));
  try {
    const fresh = await get();
    store.setMeta("symbols", [...fresh].join(" "));
    store.setMeta("symbols_at", Date.now());
    return fresh;
  } catch (e) {
    if (!saved) throw e;
    console.warn("[bsky] 상장 목록을 새로 받지 못해 지난 것을 씁니다:", e instanceof Error ? e.message : e);
    return new Set(saved.split(" "));
  }
}

export interface BskyDeps {
  store: BskyStore;
  symbols: () => Promise<Set<string>>;
  open: (url: string) => WebSocket;
}

/** 수집을 돌린다. 돌려준 함수를 부르면 저장하고 멈춘다. */
export function runBsky({ store, symbols, open }: BskyDeps): () => void {
  let listed = new Set<string>();
  let ws: WebSocket | null = null;
  let host = 0, lastHost = 0, fails = 0, lastMsg = 0, stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const timers: Array<ReturnType<typeof setInterval>> = [];

  const later = (ms: number, fn: () => void) => { clearTimeout(retry); retry = setTimeout(fn, ms); (retry as { unref?: () => void }).unref?.(); };
  const flush = () => {
    try { store.flush(); } catch (e) { console.warn("[bsky] 저장 실패 — 다음에 다시:", e instanceof Error ? e.message : e); }
  };
  const drop = () => {
    const old = ws;
    ws = null;
    if (!old) return;
    old.onmessage = old.onclose = old.onerror = null;
    try { old.close(); } catch { /* 이미 닫힘 */ }
  };

  const connect = () => {
    if (stopped) return;
    let url = `wss://${BSKY.HOSTS[host]}/subscribe?wantedCollections=app.bsky.feed.post`;
    if (store.cursor != null) url += `&cursor=${store.cursor - (host === lastHost ? 0 : BSKY.SWITCH_OVERLAP_US)}`;
    store.resumed();
    lastMsg = Date.now();
    let behind = 0;
    const lost = (why: string) => {
      drop(); flush();
      if (++fails % BSKY.SWITCH_AFTER === 0) host = (host + 1) % BSKY.HOSTS.length;
      const wait = Math.min(BSKY.RETRY_MS * 2 ** (fails - 1), BSKY.RETRY_MAX_MS);
      console.warn(`[bsky] ${why} — ${wait / 1000}초 뒤 다시 연결`);
      later(wait, connect);
    };
    try { ws = open(url); } catch (e) { lost(e instanceof Error ? e.message : String(e)); return; }
    ws.onerror = () => {};
    ws.onclose = () => lost("연결이 끊겼습니다");
    ws.onmessage = (m: { data: unknown }) => {
      const ev = readEvent(String(m.data), listed);
      if (!ev) return;
      lastMsg = Date.now(); fails = 0; lastHost = host;
      try { store.apply(ev); } catch (e) { console.warn("[bsky] 저장 실패 — 다음에 다시:", e instanceof Error ? e.message : e); }
      if (lastMsg - ev.us / 1000 > BSKY.BEHIND_MS && ++behind >= BSKY.BURST) { drop(); flush(); later(BSKY.BURST_REST_MS, connect); }
    };
  };

  const begin = async () => {
    if (stopped) return;
    try { listed = await symbols(); } catch (e) {
      console.warn("[bsky] 상장 목록을 받지 못해 시작을 미룹니다:", e instanceof Error ? e.message : e);
      later(BSKY.SYMBOLS_RETRY_MS, begin);
      return;
    }
    if (stopped) return;
    console.log(`[bsky] 수집 시작 — 상장 ${listed.size}종목`);
    connect();
    timers.push(
      setInterval(flush, BSKY.FLUSH_MS),
      setInterval(() => { if (ws && Date.now() - lastMsg > BSKY.SILENT_MS) ws.onclose?.(new Event("close") as CloseEvent); }, 15_000),
      setInterval(() => { symbols().then(s => { listed = s; }).catch(() => {}); }, BSKY.SYMBOLS_TTL_MS / 4),
    );
    for (const t of timers) (t as { unref?: () => void }).unref?.();
  };
  void begin();
  return () => { stopped = true; clearTimeout(retry); timers.forEach(clearInterval); drop(); flush(); };
}

type G = { __radditBsky?: BskyStore | null };

/** 수집기 기동 — 멱등. 미들웨어가 요청마다 부른다. 저장소를 못 열면 켜지 않고 페이지도 죽이지 않는다. */
export function ensureBskyCollect(): void {
  const g = globalThis as G;
  if (g.__radditBsky !== undefined || !bskyEnabled()) return;
  g.__radditBsky = null;
  try {
    const sqlite = loadSqlite();
    if (!sqlite) throw new Error("node:sqlite 없음");
    const dir = dirname(process.env.RADDIT_DB_PATH || "./data/raddit.db");
    mkdirSync(dir, { recursive: true });
    const db = new sqlite.DatabaseSync(join(dir, "bsky.db"));
    db.exec("PRAGMA journal_mode = WAL");
    const store = new BskyStore(db);
    g.__radditBsky = store;
    runBsky({ store, symbols: () => loadSymbols(store), open: (u) => new WebSocket(u) });
  } catch (e) {
    console.warn("[bsky] 수집을 켜지 못했습니다:", e instanceof Error ? e.message : e);
  }
}

/** /api/version 용. 꺼져 있으면 null. */
export function currentBskyHealth(): BskyHealth | null {
  return bskyEnabled() ? bskyHealth((globalThis as G).__radditBsky?.db ?? null) : null;
}
