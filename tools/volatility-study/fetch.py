"""야후 시세(v7 quote · v8 일봉+분할 · v10 실적일) — raddit-astro/src/lib/upstream.ts 와 같은 소스.

    python fetch.py quote <data 폴더>
    python fetch.py px|earn <data 폴더> <shard> <n>      # shard 0..n-1 을 동시에(3개 권장)
"""
import concurrent.futures as cf, json, sys, threading, time
import pandas as pd, requests

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"}
YF = "https://query1.finance.yahoo.com"
START = 1775001600                                # 2026-04-01 — 6월 사건의 20일 평균까지
rd = lambda p: pd.read_csv(p, keep_default_na=False, na_values=[""])


def auth():
    s = requests.Session(); s.headers.update(UA)
    s.get("https://fc.yahoo.com", timeout=10)
    return s, s.get(f"{YF}/v1/test/getcrumb", timeout=10).text


def quotes(d):
    t = {"SPY"}
    for f in ("mention", "mention_local", "bfhour"): t |= set(rd(f"{d}/{f}.csv.gz").ticker)
    t = sorted(t); s, crumb = auth(); q = []
    for i in range(0, len(t), 100):
        r = s.get(f"{YF}/v7/finance/quote", params={"symbols": ",".join(t[i:i + 100]), "crumb": crumb}, timeout=20); r.raise_for_status()
        q += r.json()["quoteResponse"]["result"]
    k = ["symbol", "quoteType", "marketCap", "sharesOutstanding", "regularMarketPrice", "exchange", "earningsTimestamp"]
    pd.DataFrame([{x: v.get(x) for x in k} for v in q]).to_csv(f"{d}/quote.csv.gz", index=False); print("quote", len(q), "/", len(t))


def shard(kind, d, i, n):
    Q = rd(f"{d}/quote.csv.gz"); syms = sorted(Q[Q.quoteType.isin(["EQUITY", "ETF"] if kind == "px" else ["EQUITY"])].symbol)[i::n]
    base, crumb = auth() if kind == "earn" else (None, None); L = threading.local(); now = int(time.time())

    def one(tk):
        if not hasattr(L, "s"):
            L.s = requests.Session(); L.s.headers.update(UA)
            if base: L.s.cookies.update(base.cookies)
        err = None
        for a in range(3):
            try:
                if kind == "px": r = L.s.get(f"{YF}/v8/finance/chart/{tk}", params=dict(period1=START, period2=now, interval="1d", events="split"), timeout=8)
                else: r = L.s.get(f"{YF}/v10/finance/quoteSummary/{tk}", params=dict(modules="earnings", crumb=crumb), timeout=8)
                if r.status_code != 200:
                    err = r.status_code
                    if err == 429 or err >= 500: time.sleep(3 * (a + 1)); continue
                    return tk, None, err
                if kind == "earn":
                    e = (r.json()["quoteSummary"]["result"][0].get("earnings") or {}).get("earningsChart", {}).get("quarterly", [])
                    return tk, [(tk, x.get("calendarQuarter"), (x.get("reportedDate") or {}).get("raw")) for x in e], []
                x = r.json()["chart"]["result"][0]
                if "timestamp" not in x: return tk, None, "empty"
                o = x["indicators"]["quote"][0]
                return (tk, [(tk, ts, *(o[k][j] for k in ("open", "high", "low", "close", "volume"))) for j, ts in enumerate(x["timestamp"])],
                        [(tk, v["date"], v["numerator"], v["denominator"]) for v in x.get("events", {}).get("splits", {}).values()])
            except Exception as e: err = repr(e)[:80]; time.sleep(1)
        return tk, None, err

    rows, sp, bad = [], [], {}
    with cf.ThreadPoolExecutor(5) as ex:
        for tk, r, e in ex.map(one, syms):
            if r is None: bad[tk] = e
            else: rows += r; sp += e
    pd.DataFrame(rows, columns=["ticker", "ts", *"ohlcv"] if kind == "px" else ["ticker", "cq", "ts"]).to_csv(f"{d}/{kind}_{i}.csv.gz", index=False)
    if kind == "px": pd.DataFrame(sp, columns=["ticker", "ts", "num", "den"]).to_csv(f"{d}/split_{i}.csv", index=False)
    print(kind, i, "ok", len(syms) - len(bad), "실패", json.dumps(bad))


if __name__ == "__main__":
    if sys.argv[1] == "quote": quotes(sys.argv[2])
    else: shard(sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]))
