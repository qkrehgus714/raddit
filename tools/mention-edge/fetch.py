"""야후 일봉과 분할(volatility-study/fetch.py 와 같은 출처). 받은 티커는 건너뛰므로 끊겨도 이어 받는다.

    python fetch.py <data 폴더> <shard> <n> [시작일 끝일]
    python fetch.py <data 폴더> <shard> <n> splits        # 가격 구간 뒤의 분할만. 야후 가격은 오늘까지의 분할로 보정돼 있어 빠지면 당시 가격이 틀린다
"""
import concurrent.futures as cf, sys, threading, time
from pathlib import Path
import pandas as pd, requests

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"}
L = threading.local()


def one(tk, a, b, iv="1d"):
    if not hasattr(L, "s"): L.s = requests.Session(); L.s.headers.update(UA)
    err = None
    for k in range(4):
        try:
            r = L.s.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{tk}", params=dict(period1=a, period2=b, interval=iv, events="split"), timeout=10)
            if r.status_code == 429 or r.status_code >= 500: err = r.status_code; time.sleep(4 * (k + 1)); continue
            if r.status_code != 200: return tk, None, None, None, r.status_code
            x = r.json()["chart"]["result"][0]
            if "timestamp" not in x: return tk, None, None, None, "empty"
            o = x["indicators"]["quote"][0]
            p = pd.DataFrame({"ticker": tk, "ts": x["timestamp"], **{c: o[n] for c, n in zip("ohlcv", ("open", "high", "low", "close", "volume"))}})
            s = [(tk, v["date"], v["numerator"], v["denominator"]) for v in x.get("events", {}).get("splits", {}).values()]
            return tk, p, s, x["meta"].get("instrumentType"), None
        except Exception as e: err = repr(e)[:60]; time.sleep(1)
    return tk, None, None, None, err


if __name__ == "__main__":
    d, i, n = Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
    late = sys.argv[4:5] == ["splits"]
    a, b = (int(pd.Timestamp(x, tz="UTC").timestamp()) for x in (("2025-03-01", str(pd.Timestamp.now().date())) if late else sys.argv[4:6] or ("2018-06-01", "2025-03-01")))
    if late:
        t = pd.read_csv(d / "tickers.csv", keep_default_na=False).ticker.tolist()[i::n]
        with cf.ThreadPoolExecutor(5) as ex: R = list(ex.map(lambda x: one(x, a, b, "1mo"), t))
        pd.DataFrame([x for r in R for x in (r[2] or [])], columns=["ticker", "ts", "num", "den"]).to_csv(d / f"split_{i}_late.csv", index=False)
        bad = [(r[0], r[4]) for r in R if r[1] is None]; sys.exit(print(i, "분할", sum(len(r[2] or []) for r in R), "실패", len(bad), bad[:80]))
    syms = ["SPY"] * (i == 0) + pd.read_csv(d / "tickers.csv", keep_default_na=False).ticker.tolist()[i::n]
    done = {t for f in d.glob(f"px_{i}_*.parquet") for t in pd.read_parquet(f, columns=["ticker"]).ticker.unique()}
    syms = [s for s in syms if s not in done]
    with cf.ThreadPoolExecutor(5) as ex:
        for c in range(0, len(syms), 200):
            R = list(ex.map(lambda t: one(t, a, b), syms[c:c + 200])); k = int(time.time())
            ok = [r for r in R if r[1] is not None]
            if ok: pd.concat([r[1] for r in ok]).to_parquet(d / f"px_{i}_{k}.parquet", index=False)
            pd.DataFrame([x for r in ok for x in r[2]], columns=["ticker", "ts", "num", "den"]).to_csv(d / f"split_{i}_{k}.csv", index=False)
            pd.DataFrame([(r[0], r[3], r[4]) for r in R], columns=["ticker", "type", "err"]).to_csv(d / f"meta_{i}_{k}.csv", index=False)
            print(i, c + len(R), "/", len(syms), "실패", len(R) - len(ok), flush=True)
