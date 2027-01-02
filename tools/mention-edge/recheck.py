"""판정이 아닌 참고 계산. plan.md 의 정의를 그대로 쓴다.

    python recheck.py raddit <volatility-study data 폴더> <출력 폴더>   # raddit 이력(2026-08~12, ApeWisdom)에서 H1·H2·H4·H6
    python recheck.py posthoc <data 폴더> <출력 폴더>                  # 결과를 본 뒤 추가: 두 기간 합산, 소형주(IWM)·전체 종목 평균 헤지
    python recheck.py unmatched <data 폴더> <출력 폴더>                # 결과를 본 뒤 추가: 비교 종목이 없던 사건
    python recheck.py overheat <data 폴더> <출력 폴더>                 # 결과를 본 뒤 추가: 과열만으로 설명되는가
"""
import glob, sys
from pathlib import Path
import numpy as np, pandas as pd
import edge as e

rd = lambda p: pd.read_csv(p, keep_default_na=False, na_values=[""])
cl = lambda d, f: pd.to_datetime(pd.Series(np.asarray(d))).dt.strftime(f).to_numpy()


def raddit(d, out):
    px = pd.concat([rd(f) for f in glob.glob(f"{d}/px_[0-9].csv.gz")]); Q = rd(f"{d}/quote.csv.gz")
    from prep import NOISE, WORD
    keep = (set(Q[Q.quoteType == "EQUITY"].symbol) - NOISE - WORD) | {"SPY"}; px = px[px.ticker.isin(keep)]
    px["d"] = pd.to_datetime(px.ts, unit="s", utc=True).dt.tz_convert("America/New_York").dt.strftime("%Y-%m-%d")
    px = px.drop_duplicates(["ticker", "d"], keep="last"); P = {k: px.pivot(index="d", columns="ticker", values=k).astype(float) for k in "ohlcv"}
    days = P["c"].index[P["c"]["SPY"].notna()]; P = {k: v.loc[days] for k, v in P.items()}; raw = P["c"].copy()
    for s in pd.concat([rd(f) for f in glob.glob(f"{d}/split_[0-9].csv")]).itertuples():
        if s.ticker in raw: raw.loc[raw.index < str(pd.Timestamp(s.ts, unit="s", tz="UTC").tz_convert("America/New_York").date()), s.ticker] *= s.num / s.den
    days, cols = list(days), list(P["c"].columns); F = e.features(P, raw); F["etf"] = np.array([c == "SPY" for c in cols])
    m = pd.concat([rd(f"{d}/{f}.csv.gz")[["ts", "ticker", "mentions"]] for f in ("mention_local", "mention")])
    W = m.pivot_table(index="ts", columns="ticker", values="mentions", aggfunc="last").fillna(0).reindex(columns=cols, fill_value=0)
    ts, V = W.index.to_numpy(float), W.to_numpy(float); M, B = (np.full((len(days), len(cols)), np.nan) for _ in range(2))
    for i, x in enumerate(days):
        c = e.et(x, "13:00" if x in e.HALF else "16:00"); k = np.searchsorted(ts, c, side="right") - 1
        w = (ts >= c - 7 * 86400) & (ts < c - 86400)
        if k >= 0 and c - ts[k] <= 3 * 3600: M[i] = V[k]
        if w.sum() >= 48: B[i] = V[w].mean(0)
    E, S, PS = e.events(M, B, np.zeros_like(M), F); E = {k: E[k] for k in ("H1", "H2", "H4", "H4fast", "H6")}
    D, PL = e.collect(E, S, PS, F, days, cols, cols.index("SPY"), ("2026-08-01", "2026-12-31"))
    R = e.summarize(D, PL, int((~np.isnan(B[:, 0]) & ~np.isnan(M[:, 0])).sum())); R.to_csv(out / "raddit2026.csv", index=False)
    print("판정 가능한 날", int((~np.isnan(B[:, 0]) & ~np.isnan(M[:, 0])).sum())); print(R[R.h.isin(["H1", "H2", "H4", "H6"])].set_index("h").T.to_string(float_format=lambda v: f"{v:.4g}"))


def posthoc(d, out):
    D = pd.concat([rd(out / f"events_{p}.csv") for p in ("discovery", "holdout")]); rs = np.random.default_rng(1)
    P, raw, days = e.load_prices(d); F = e.features(P, raw); ix = {x: i for i, x in enumerate(days)}
    _, iwm, _, _, err = e_fetch("IWM"); iwm.index = pd.to_datetime(iwm.ts, unit="s", utc=True).dt.tz_convert("America/New_York").dt.strftime("%Y-%m-%d"); iwm = iwm.reindex(days)
    big = (F["price"] >= 1) & (F["dv"] >= 1e6); tab = []
    for h in ("H1", "H2", "H3", "H5", "H6"):
        sg, a, b, w = e.SPEC[h]; R = e.outcome(F, a, b); n = len(days); r2 = np.full(n, np.nan); r2[:n - b] = iwm.c.to_numpy()[b:] / iwm.o.to_numpy()[a:n - b + a] - 1
        base = e.lag(big) if h == "H5" else big
        uni = np.array([np.nanmean(R[i][base[i]]) if (base[i] & ~np.isnan(R[i])).any() else np.nan for i in range(n)])
        x = D[D.h == h].copy(); i = x.d.map(ix).to_numpy(); c = x.sp + x.bo + e.FEE
        x["SPY"] = sg * (x.ret - x.spy) - c; x["IWM"] = sg * (x.ret - r2[i]) - c; x["전체평균"] = sg * (x.ret - uni[i]) - c; x["비교군"] = x.ab_main
        for k in ("비교군", "SPY", "IWM", "전체평균"):
            for nm, y in {"합산": x, "앞": x[x.d < "2023"], "뒤": x[x.d >= "2023"]}.items():
                y = y.dropna(subset=[k]); t = e.test([(y[k].to_numpy(), cl(y.d, "%Y-%m" if w == "M" else "%G-%V"), y.ticker.to_numpy())], 2000, rs)
                tab.append(dict(h=h, 기준=k + ("" if k == "비교군" else " 대비, 비용 뺌"), 기간=nm, n=len(y), 평균=100 * t["est"], 하한=100 * t["lo"], 상한=100 * t["hi"], t=t["t"]))
    T = pd.DataFrame(tab); T.to_csv(out / "posthoc.csv", index=False); print(T.round(2).to_string(index=False))


def unmatched(d, out):
    """결과를 본 뒤 추가: 허용 폭 안에 비교 종목이 없던 사건을, 폭을 없애고 가장 가까운 5개와 비교한다."""
    D = pd.concat([rd(out / f"events_{p}.csv") for p in ("discovery", "holdout")]); D = D[~D.matched & D.h.isin(["H1", "H3"])]; rs = np.random.default_rng(1)
    F, days, cols, M, B, pre = e.prepare(d); E, S, _ = e.events(M, B, pre, F); ix, cx = ({x: i for i, x in enumerate(v)} for v in (days, cols)); tab = []
    X, p = e.match_space(F, "H3"); X = [(np.nan_to_num(x, nan=99.), s, 1e9) for x, s, _ in X]
    for h in ("H1", "H3"):
        sg, a, b, w = e.SPEC[h]; R = e.outcome(F, a, b); ok = ~(S | e.within(S, 5)) & ~E[h] & ~F["etf"] & (F["price"] >= .5) & (F["dv"] >= 2e5) & ~np.isnan(F["rng20"]) & ~np.isnan(F["vol0"]); x = D[D.h == h].copy(); ab, r0, c0 = [], [], []
        for y in x.itertuples():
            i, j = ix[y.d], cx[y.ticker]; q = e.peers(X, p, i, j, ok); ab.append(sg * (y.ret - np.nanmean(R[i, q]))); r0.append(F["ret0"][i, j]); c0.append(np.nanmean(F["ret0"][i, q]))
        x["ab"] = ab; x["gross"] = x.hedged; x["net"] = x.hedged - x.sp - x.bo - e.FEE
        print(h, "당일 등락: 사건", round(np.nanmean(r0), 3), "비교", round(np.nanmean(c0), 3))
        for k in ("ab", "gross", "net"):
            for nm, y in {"앞": x[x.d < "2023"], "뒤": x[x.d >= "2023"], "합산": x}.items():
                y = y.dropna(subset=[k]); t = e.test([(y[k].to_numpy(), cl(y.d, "%Y-%m" if w == "M" else "%G-%V"), y.ticker.to_numpy())], 2000, rs)
                tab.append(dict(h=h, 지표=k, 기간=nm, n=len(y), 평균=100 * t["est"], 하한=100 * t["lo"], 상한=100 * t["hi"], t=t["t"], 중앙값=100 * y[k].median(), 최악=100 * y[k].min()))
    T = pd.DataFrame(tab); T.to_csv(out / "unmatched.csv", index=False); print(T.round(2).to_string(index=False))


def overheat(d, out):
    """결과를 본 뒤 추가: 하루 +15% 이상 오른 날을 등락 구간별로 나눠, 언급 유무에 따라 20거래일 뒤 하락(SPY 대비, 비용 전)이 다른지 본다."""
    F, days, cols, M, B, pre = e.prepare(d); E, S, _ = e.events(M, B, pre, F); R = e.outcome(F, 1, 20); rs = np.random.default_rng(1); tab = []
    up = (F["ret0"] >= .15) & (F["price"] >= 1) & (F["dv"] >= 1e6) & ~F["etf"] & ~np.isnan(F["rng20"]); up &= ~e.within(up, 5)
    dd = np.array(days); per = {"앞": (dd >= "2020-01-01") & (dd < "2022-12-01"), "뒤": (dd >= "2023-01-01") & (dd <= "2024-12-31")}
    g = {"처음 상위 20위": E["H3"], "그 밖의 급증": S & ~E["H3"], "급증 아님": ~S & ~E["H3"]}
    for lo, hi in ((.15, .3), (.3, .6), (.6, 99)):
        for pn, pm in per.items():
            for k, m in g.items():
                i, j = np.nonzero(up & m & pm[:, None] & (F["ret0"] >= lo) & (F["ret0"] < hi)); y = -(R[i, j] - R[i, cols.index("SPY")]); q = ~np.isnan(y)
                if q.sum() < 5: continue
                t = e.test([(y[q], cl(dd[i[q]], "%Y-%m"), np.array(cols)[j[q]])], 1000, rs)
                tab.append(dict(당일=f"{lo:.0%}~{hi:.0%}" if hi < 9 else "60% 이상", 기간=pn, 묶음=k, n=int(q.sum()), 하락=100 * t["est"], 하한=100 * t["lo"], 상한=100 * t["hi"], 중앙값=100 * np.median(y[q])))
    T = pd.DataFrame(tab); T.to_csv(out / "overheat.csv", index=False); print(T.round(1).to_string(index=False))


def e_fetch(t):
    from fetch import one
    return one(t, 1527811200, 1740787200)


if __name__ == "__main__":
    out = Path(sys.argv[3]); {"raddit": raddit, "posthoc": posthoc, "unmatched": unmatched, "overheat": overheat}[sys.argv[1]](sys.argv[2], out)
