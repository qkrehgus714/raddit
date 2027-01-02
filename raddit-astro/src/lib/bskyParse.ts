/**
 * Bluesky 스트림(Jetstream v1) 메시지 → 종목. 순수 함수만 둔다.
 * 설계: docs/superpowers/specs/2026-12-31-bluesky-collect-design.md
 */

/** 거의 전부 코인 이야기인 표시. 같은 이름의 ETF·주식이 상장돼 있어도 세지 않는다. */
const COIN = new Set(("BTC ETH XRP LTC BCH LINK SOL ADA DOGE BNB TRX XLM HBAR AVAX DOT SHIB PEPE ZEC XMR TAO HYPE " +
  "USDT USDC").split(" "));
/** 주식일 수도 코인일 수도 있는 표시. 같은 글에 코인 이야기가 있으면 세지 않는다. */
const EITHER = new Set(("SUI NEAR STX UNI OP APT STRK COMP VET QNT BAL FET BIT ONE ICP ATOM ALGO GRT PUMP AR INJ SEI TIA " +
  "JUP ENA ARB IMX MKR AAVE CRV LDO FIL TON KAS RUNE FLOW MANA SAND AXS CHZ GALA DASH ETC BONK WIF TRUMP RAY ORCA PYTH W " +
  "ZK JTO S RNDR PENDLE CAKE GAS MASK SNX LRC ZRX BAT ENJ KNC THETA HNT ROSE CELO NEO WLD BLUR ENS GMX MOVE ME IP PI CORE " +
  "ASTER SUSHI YFI WETH DAO OCEAN").split(" "));
/** 통화 표시 */
const CURRENCY = new Set(["USD", "US", "CAD", "AUD", "EUR", "GBP", "JPY"]);
const COIN_TALK = /\b(crypto\w*|tokens?|coins?|altcoins?|memecoins?|blockchain|defi|airdrops?|staking|binance|bybit|kraken|on-?chain|web3|nfts?|perps?|bitcoin|ethereum|solana|btc|eth|usdt|usdc)\b/i;
const TAG = /(?<![A-Za-z0-9$_])\$([A-Z]{1,5}(?:\.[AB])?)(?![A-Za-z0-9_])/g;

/** 다른 곳에서 옮겨 온 옛 글을 거르는 기준 */
const MAX_POST_AGE_MS = 86_400_000;

export function cashtags(text: string, listed: ReadonlySet<string>): string[] {
  const all = new Set([...text.matchAll(TAG)].map(m => m[1]));
  let coinTalk: boolean | null = null;
  return [...all].filter(t => {
    if (!listed.has(t) || COIN.has(t) || CURRENCY.has(t)) return false;
    if (!EITHER.has(t)) return true;
    coinTalk ??= COIN_TALK.test(text) || [...all].some(x => COIN.has(x));
    return !coinTalk;
  });
}

export type BskyEvent =
  | { kind: "post"; us: number; did: string; rkey: string; tickers: string[] }
  | { kind: "delete"; us: number; did: string; rkey: string }
  | { kind: "gone"; us: number; did: string }
  /** 셀 종목이 없는 메시지. post 면 새 글이었다 — 스트림이 살아 있는지 보는 데 쓴다 */
  | { kind: "other"; us: number; post: boolean };

/** us = 서버가 메시지를 받은 시각(마이크로초). 이어 받는 위치로도 쓴다. 못 읽으면 null. */
export function readEvent(raw: string, listed: ReadonlySet<string>): BskyEvent | null {
  // 초당 수십~수천 건이다. $표시가 없는 글은 JSON 을 풀지 않고 넘긴다
  const head = /"time_us":(\d+)/.exec(raw.slice(0, 200));
  if (head && raw.includes('"operation":"create"') && !/\$[A-Z]/.test(raw)) return { kind: "other", us: Number(head[1]), post: true };
  let m: any;
  try { m = JSON.parse(raw); } catch { return null; }
  const us = m?.time_us, did = m?.did;
  if (typeof us !== "number" || typeof did !== "string") return null;
  if (m.kind === "account") return m.account?.active === false ? { kind: "gone", us, did } : { kind: "other", us, post: false };
  const c = m.commit;
  if (m.kind !== "commit" || c?.collection !== "app.bsky.feed.post" || typeof c.rkey !== "string") return { kind: "other", us, post: false };
  if (c.operation === "delete") return { kind: "delete", us, did, rkey: c.rkey };
  if (c.operation !== "create") return { kind: "other", us, post: false };
  const written = Date.parse(c.record?.createdAt);
  if (us / 1000 - written > MAX_POST_AGE_MS) return { kind: "other", us, post: true };
  const tickers = cashtags(String(c.record?.text ?? ""), listed);
  return tickers.length ? { kind: "post", us, did, rkey: c.rkey, tickers } : { kind: "other", us, post: true };
}

/** 나스닥이 공개하는 전체 상장 목록(ETF 포함)에서 종목 기호만. 시험용 종목·우선주·워런트 기호는 뺀다. */
export function parseSymbols(file: string, min = 5_000): Set<string> {
  const [head, ...rows] = file.split(/\r?\n/);
  const cols = head.split("|");
  const sym = cols.indexOf("Symbol"), test = cols.indexOf("Test Issue");
  if (sym < 0 || test < 0) throw new Error("상장 목록의 모양이 다릅니다");
  const out = new Set<string>();
  for (const r of rows) {
    const f = r.split("|");
    if (f[test] === "N" && /^[A-Z]{1,5}(\.[AB])?$/.test(f[sym])) out.add(f[sym]);
  }
  if (out.size < min) throw new Error(`상장 목록이 너무 짧습니다 (${out.size}개)`);
  return out;
}
