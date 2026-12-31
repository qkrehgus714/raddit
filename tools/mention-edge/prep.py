"""언급 1건 1행 자료 → 티커별 시간당 언급 수, 가격을 받을 티커 목록.

    python prep.py <reddit_ticker_mentions_2019_2024.parquet> <data 폴더>
"""
import sys
from pathlib import Path
import numpy as np, pandas as pd

NOISE = {"AG", "PB", "SF", "GLP", "ATS"}                                  # volatility-study 와 같은 목록
WORD = set("IT ES YOU PR AGI ARR AM GOAT TIL ALL ONE ON SO BIG RUN LOVE DD CEO EV AI OPEN NOW IQ "
           "EU LINK DC API LOT MA GL IP GO AN BE DTE AAA".split())
REUSED = {"BBBY", "GOLD"}                                                 # 2019~2024년과 지금의 회사가 다르다
T0 = int(pd.Timestamp("2018-12-31", tz="UTC").timestamp())

if __name__ == "__main__":
    out = Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
    d = pd.read_parquet(sys.argv[1], columns=["time", "ticker", "unit_type"])
    g = d.groupby("ticker", observed=True).agg(n=("time", "size"), cash=("unit_type", lambda s: (s == "cashtag").mean()))
    keep = g[(g.n >= 30) & (g.cash >= .02) & ~g.index.isin(NOISE | WORD | REUSED)].index
    d = d[d.ticker.isin(keep)]
    h = d.assign(h=(d.time - T0) // 3600).groupby(["ticker", "h"], observed=True).size().rename("n").reset_index()
    h.to_parquet(out / "hour.parquet", index=False)
    pd.Series(sorted(keep), name="ticker").to_csv(out / "tickers.csv", index=False)
    print("티커", len(g), "→", len(keep), "· 언급", int(g.n.sum()), "→", len(d))
