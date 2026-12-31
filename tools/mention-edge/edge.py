"""사전 등록(plan.md)한 가설 6개의 계산.

    python edge.py <data 폴더> <출력 폴더> discovery|holdout

holdout 은 한 번만 연다. 이미 연 기록(holdout.lock)이 있으면 멈춘다(같은 코드의 재현은 --reproduce).
"""
import sys, time
from pathlib import Path
import numpy as np, pandas as pd
from scipy import stats

HALF = {"2018-07-03", "2018-11-23", "2018-12-24", "2019-07-03", "2019-11-29", "2019-12-24", "2020-11-27", "2020-12-24", "2021-11-26", "2022-11-25",
        "2023-07-03", "2023-11-24", "2024-07-03", "2024-11-29", "2024-12-24", "2026-11-27", "2026-12-24"}
T0 = int(pd.Timestamp("2018-12-31", tz="UTC").timestamp())
K = 2
PERIOD = {"discovery": ("2019-01-01", "2022-12-31"), "holdout": ("2023-01-01", "2024-12-31")}
# 이름: 방향, 들어가는 날(시가), 나오는 날(종가), 군집
SPEC = {"H1": (-1, 1, 5, "W"), "H2": (1, 1, 10, "M"), "H3": (-1, 1, 20, "M"), "H4": (-1, 1, 5, "W"), "H5": (-1, 0, 0, "W"), "H6": (-1, 1, 5, "W")}
FEE = .013


def lag(a, k=1):
    out = np.full(a.shape, np.nan) if a.dtype.kind == "f" else np.zeros_like(a)
    out[k:] = a[:-k] if k else a
    return out


def roll(a, w, minp=None):
    return pd.DataFrame(a).rolling(w, min_periods=minp or w).mean().to_numpy()


def within(flag, k):
    """앞 k 거래일(오늘 제외) 안에 flag 가 있었나."""
    r = np.zeros_like(flag)
    for i in range(1, k + 1): r[i:] |= flag[:-i]
    return r


def et(day, hhmm):
    return pd.Timestamp(f"{day} {hhmm}", tz="America/New_York").timestamp()


def load_prices(d):
    m = pd.concat([pd.read_csv(f, keep_default_na=False) for f in Path(d).glob("meta_*.csv")])
    eq = set(m[m.type == "EQUITY"].ticker) | {"SPY"}
    px = pd.concat([pd.read_parquet(f) for f in Path(d).glob("px_*.parquet")]); px = px[px.ticker.isin(eq)]
    px["d"] = pd.to_datetime(px.ts, unit="s", utc=True).dt.tz_convert("America/New_York").dt.strftime("%Y-%m-%d")
    px = px.drop_duplicates(["ticker", "d"], keep="last")
    P = {k: px.pivot(index="d", columns="ticker", values=k).astype(float) for k in "ohlcv"}
    days = P["c"].index[P["c"]["SPY"].notna()]
    P = {k: v.loc[days].where(lambda x: x > 0) for k, v in P.items()}
    raw = P["c"].copy()
    for s in pd.concat([pd.read_csv(f, keep_default_na=False) for f in Path(d).glob("split_*.csv")]).itertuples():
        if s.ticker in raw: raw.loc[raw.index < pd.Timestamp(s.ts, unit="s", tz="UTC").tz_convert("America/New_York").strftime("%Y-%m-%d"), s.ticker] *= float(s.num) / float(s.den)
    return P, raw, list(days)


def mention_frames(hour, cols, days):
    """시간당 언급 수 → 날짜×티커의 M, B, 장전 17시간 언급."""
    kc = np.array([(et(d, "13:00" if d in HALF else "16:00") - T0) / 3600 for d in days]).astype(int)
    kp = np.array([(et(d, "09:00") - T0) / 3600 for d in days]).astype(int)
    M, B, pre = (np.full((len(days), len(cols)), np.nan) for _ in range(3))
    ok, okp = kc >= 192, kp >= 24
    n = max(kc.max(), int(hour.h.max())) + 2
    col = {t: i for i, t in enumerate(cols)}
    end = int(hour.h.max()) + 1
    ok &= kc <= end; okp &= kp <= end
    for t, g in hour[hour.ticker.isin(col)].groupby("ticker"):
        x = np.zeros(n); np.add.at(x, g.h.to_numpy(), g.n.to_numpy())
        c = np.concatenate([[0], np.cumsum(x)]); cc = np.concatenate([[0], np.cumsum(c)])   # c[k]: k시 이전 건수
        j, k = col[t], kc[ok]
        M[ok, j] = c[k] - c[k - 24]
        B[ok, j] = ((cc[k - 24] - cc[k - 168]) - (cc[k - 48] - cc[k - 192])) / 144
        pre[okp, j] = c[kp[okp]] - c[kp[okp] - 17]
    return M, B, pre


def surge(M, B):
    f = np.ones(len(M))
    for i in range(len(M)):
        u = B[i] >= 5
        if u.sum() >= 10: f[i] = np.clip(np.median((M[i, u] + K) / (B[i, u] + K)), .25, 4)
    Ba = B * f[:, None]
    with np.errstate(invalid="ignore"):
        return (M >= 10) & (M - Ba >= 8) & ((M + K) / (Ba + K) >= 3)


def features(P, raw):
    o, h, l, c, v = (P[k].to_numpy(float) for k in "ohlcv"); pc = lag(c); r = raw.to_numpy(float)
    with np.errstate(all="ignore"):
        rng = (h - l) / pc; dv = roll(c * v, 20, 15)
        F = dict(o=o, c=c, price=r, dv=dv, rng20=roll(rng, 20, 15), ret0=c / pc - 1, gap=o / pc - 1, ret5=c / lag(c, 5) - 1,
                 vol0=v / lag(roll(v, 20, 15)), vol5=roll(v, 5) / lag(roll(v, 20, 15), 5))
        q = np.fmax(np.abs(np.log(c / pc)), np.abs(np.log(o / pc)))
    F["bad"] = np.nan_to_num(q) >= np.log(5)
    return F


def events(M, B, pre, F, hist=250):
    """가설별 사건 행렬(판정일 D). H4 는 느림·빠름 둘을 D+3 행에 둔다. 어느 값도 판정일 뒤를 보지 않는다."""
    S = surge(M, B); first = S & ~within(S, 5)
    liq = (F["price"] >= 1) & (F["dv"] >= 1e6); base = ~np.isnan(F["rng20"]) & ~np.isnan(F["vol0"])
    E = {"H1": first & (F["ret0"] >= .10) & liq & base,
         "H6": first & (F["price"] < 5) & (F["price"] >= .5) & (F["dv"] >= 2e5) & base}
    m5, m20 = roll(M, 5), lag(roll(M, 20), 5)
    above = sum((lag(M, i) if i else M) > m20 for i in range(5))
    q = (m5 >= 5) & ((m5 + K) / (m20 + K) >= 2) & (above >= 4) & ~(S | within(S, 4)) & (np.abs(F["ret5"]) <= .05) & (F["vol5"] < 1.5)
    E["H2"] = q & ~within(q, 20) & liq & base
    X = np.where(np.isnan(F["c"]) | np.isnan(M), -1, M); X[:, F["etf"]] = -1
    top = np.zeros_like(S)
    for i in range(len(X)):
        w = np.argsort(-X[i], kind="stable")[:20]; top[i, w[X[i, w] > 0]] = True
    seen = np.cumsum((M > 0).any(1)); E["H3"] = top & ~within(top, hist) & (M >= 10) & liq & base & (seen > hist)[:, None]
    f3 = lag(first, 3); keep = M / np.where(lag(M, 3) > 0, lag(M, 3), np.nan)
    E["H4"], E["H4fast"] = f3 & (keep >= .5) & liq & base, f3 & (keep < .25) & liq & base
    PS = surge(pre, lag(roll(pre, 5))); liq1 = (lag(F["price"]) >= 1) & (lag(F["dv"]) >= 1e6)
    E["H5"] = PS & ~within(PS, 5) & liq1 & lag(base) & ~np.isnan(F["gap"])
    return E, S, PS


def logs(x):
    with np.errstate(all="ignore"): return np.log(np.where(x > 0, x, np.nan))


def match_space(F, h):
    """[(값, 거리 눈금, 허용 폭)], 가격대. H5 는 시가에 알 수 있는 값만 쓴다."""
    sl = lambda x: np.sign(x) * np.sqrt(np.abs(x))                          # 등락은 제곱근 눈금: 작은 등락은 촘촘히, 큰 등락은 느슨히
    p = lag(F["price"]) if h == "H5" else F["price"]
    if h == "H5": X = [(logs(lag(F["dv"])), 1, 1.5), (logs(p), 1, 1.5), (logs(lag(F["rng20"])), .35, .6), (sl(F["gap"]), .07, .12), (sl(lag(F["ret0"])), .1, .2), (logs(lag(F["vol0"])), .5, .9)]
    else: X = [(logs(F["dv"]), 1, 1.5), (logs(p), 1, 1.5), (logs(F["rng20"]), .35, .6), (sl(F["ret0"]), .07, .12), (logs(F["vol0"]), .5, .9), (sl(F["ret5"]), .1, .2)]
    return X, p


def peers(X, p, d, j, pool, k=5):
    c = pool[d] & ((p[d] < 5) == (p[d, j] < 5)); c[j] = False; dist = np.zeros(c.shape)
    for x, s, cal in X:
        g = np.abs(x[d] - x[d, j]); c &= g <= cal; dist += (np.nan_to_num(g, nan=99) / s) ** 2
    w = np.flatnonzero(c)
    return w[np.argsort(dist[w])[:k]] if len(w) >= 2 else None


def cost(dv, price, hold, short):
    sp = .03 if price < 1 else .015 if price < 5 else .001 if dv >= 1e8 else .003 if dv >= 1e7 else .008
    bo = 0 if not short else 1. if price < 5 else .05 if dv >= 1e8 else .2 if dv >= 1e7 else .5
    return sp, bo * hold / 252


def outcome(F, a, b):
    """D+a 시가 → D+b 종가. 보유 중 자료 오류가 있으면 NaN."""
    n = len(F["c"]); r = np.full(F["c"].shape, np.nan); m = n - b
    r[:m] = F["c"][b:b + m] / F["o"][a:a + m] - 1
    for i in range(a, b + 1): r[:m][F["bad"][i:i + m]] = np.nan
    return r


def collect(E, S, PS, F, days, cols, spy, span):
    lo, hi = np.searchsorted(days, span[0]), np.searchsorted(days, span[1], side="right"); rows, plc = [], []
    seen20 = {}
    for h in E:
        H = h[:2]; sg, a, b, _ = SPEC[H]; X, p = match_space(F, H)
        flag = PS if H == "H5" else S
        ok = np.zeros(S.shape, bool); ok[:, :] = ~(flag | within(flag, 5)) & ~E[h] & (~F["etf"])[None]
        ok &= (p >= .5) & ((lag(F["dv"]) if H == "H5" else F["dv"]) >= 2e5)
        R = {k: outcome(F, x, y) for k, (x, y) in {"main": (a, b), "d1": (a, a), "d20": (a, 20)}.items()}
        for d, j in zip(*np.nonzero(E[h][lo:hi])):
            d += lo
            if d + b >= len(days) or (span[1] < "2023" and days[d + b] > span[1]): continue
            q = peers(X, p, d, j, ok); r = R["main"]
            row = dict(h=h, d=days[d], ticker=cols[j], matched=q is not None, price=p[d, j], dv=F["dv"][d - (H == "H5"), j], ret0=F["ret0"][d, j], ret=r[d, j], spy=r[d, spy])
            if q is not None:
                with np.errstate(all="ignore"):
                    for k in R: v = R[k][d, q]; row[f"ab_{k}"] = sg * (R[k][d, j] - (np.nanmean(v) if (~np.isnan(v)).any() else np.nan))
                for i, (x, _, _) in enumerate(X): row[f"bal{i}"] = x[d, j] - np.nanmean(x[d, q])
                q2 = peers(X, p, d, q[0], ok)
                if q2 is not None: plc.append(dict(h=h, d=days[d], ticker=cols[q[0]], ab_main=sg * (r[d, q[0]] - np.nanmean(r[d, q2]))))
            row["sp"], row["bo"] = cost(row["dv"], row["price"], b - a + 1, sg < 0); row["hedged"] = sg * (row["ret"] - row["spy"])
            rows.append(row)
    return pd.DataFrame(rows), pd.DataFrame(plc)


def cluster_se(groups, est, reps, rs):
    """groups: [(y, d, ticker)] 묶음. est(sums, ns) → 추정량. 기간·종목 군집 재표집 중 넓은 쪽."""
    y = np.concatenate([g[0] for g in groups]); gi = np.concatenate([np.full(len(g[0]), i) for i, g in enumerate(groups)]); out = []
    for c in (1, 2):
        _, cl = np.unique(np.concatenate([np.asarray(g[c], str) for g in groups]), return_inverse=True); G = cl.max() + 1
        w = rs.multinomial(G, np.full(G, 1 / G), size=reps)
        s = [w @ np.bincount(cl, np.where(gi == i, y, 0), G) for i in range(len(groups))]; n = [w @ np.bincount(cl, gi == i, G) for i in range(len(groups))]
        with np.errstate(all="ignore"): out.append((np.nanstd(est(s, n)), G))
    return max(o[0] for o in out), out[0][1]


def test(groups, reps, rs):
    est = (lambda s, n: s[0] / n[0]) if len(groups) == 1 else (lambda s, n: s[0] / n[0] - s[1] / n[1])
    T = est([g[0].sum() for g in groups], [len(g[0]) for g in groups]); se, G = cluster_se(groups, est, reps, rs)
    q = stats.t.ppf(.975, max(1, G - 1))
    return dict(est=T, se=se, lo=T - q * se, hi=T + q * se, up95=T + stats.t.ppf(.95, max(1, G - 1)) * se, t=T / se, p1=stats.t.sf(T / se, max(1, G - 1)), clusters=G)


def summarize(D, PL, ndays, reps=4000, seed=260):
    rs = np.random.default_rng(seed); out = []
    for H, (sg, a, b, cl) in SPEC.items():
        fm = "%Y-%m" if cl == "M" else "%G-%V"
        def grp(T, col, h=H):
            x = T[(T.h == h)].dropna(subset=[col]) if len(T) else T
            return x[col].to_numpy(float), pd.to_datetime(x.d).dt.strftime(fm).to_numpy(), x.ticker.to_numpy()
        gs = lambda T, col: [grp(T, col)] + ([grp(T, col, "H4fast")] if H == "H4" else [])
        g = gs(D, "ab_main"); x = D[D.h == H]; m = x.dropna(subset=["ab_main"]); r = dict(h=H, events=len(x), n=len(g[0][0]), n2=len(g[1][0]) if H == "H4" else 0, tickers=m.ticker.nunique())
        if min(len(z[0]) for z in g) >= 10:
            r |= test(g, reps, rs); f = (lambda fn: fn(g[0][0]) - (fn(g[1][0]) if H == "H4" else 0))
            r |= dict(median=f(np.median), trim=f(lambda v: stats.trim_mean(v, .01)))
            no21 = D[~D.d.between("2021-01-01", "2021-02-28")]; g2 = gs(no21, "ab_main"); r["no_gme"] = g2[0][0].mean() - (g2[1][0].mean() if H == "H4" else 0)
            for k in ("d1", "d20"): v = gs(D, f"ab_{k}"); r[f"ab_{k}"] = v[0][0].mean() - (v[1][0].mean() if H == "H4" else 0)
            pl = gs(PL, "ab_main")
            if min(len(z[0]) for z in pl) >= 10: t = test(pl, reps, rs); r |= dict(plc=t["est"], plc_t=t["t"])
            x = x.assign(gross=x.hedged, low=x.hedged - x.sp - x.bo, net=x.hedged - x.sp - x.bo - FEE)
            r |= dict(cost=(m.sp + m.bo).mean() + FEE, gross=x.gross.mean(), net_low=x.low.mean(), net=x.net.mean())
            t = test([grp(x, "net")], reps, rs); r |= dict(net_lo=t["lo"], net_hi=t["hi"])
            r["need_n"] = np.ceil(r["n"] * ((stats.norm.ppf(.95) + stats.norm.ppf(.8)) * r["se"] / r["cost"]) ** 2); r["need_days"] = np.ceil(r["need_n"] / (r["n"] / ndays))
        out.append(r)
    return pd.DataFrame(out)


def holm(p):
    p = np.nan_to_num(np.asarray(p, float), nan=1); o = np.argsort(p); a = np.empty(len(p)); run = 0
    for i, k in enumerate(o): run = max(run, min(1, p[k] * (len(p) - i))); a[k] = run
    return a


def verdict(A, B):
    """plan.md 6절. A 앞 기간, B 뒤 기간 요약."""
    B = B.copy(); B["p_holm"] = holm(B.p1); v = []
    for a, b in zip(A.to_dict("records"), B.to_dict("records")):
        ok = a["est"] > 0 and a["p1"] < .10 and b["est"] > 0 and b["p_holm"] < .05 and b["net"] > 0 and abs(b["plc_t"]) < 2
        few = b["n"] < 30 or (b["h"] == "H4" and b["n2"] < 30)
        v.append("판단 불가" if few else "통과" if ok else "탈락" if b["up95"] < b["cost"] else "판단 불가")
    B["verdict"] = v
    return B


def prepare(d):
    P, raw, days = load_prices(d); cols = list(P["c"].columns); F = features(P, raw); F["etf"] = np.array([c == "SPY" for c in cols])
    M, B, pre = mention_frames(pd.read_parquet(Path(d) / "hour.parquet"), cols, days)
    return F, days, cols, M, B, pre


if __name__ == "__main__":
    t = time.time(); d, out, ph = sys.argv[1], Path(sys.argv[2]), sys.argv[3]; out.mkdir(parents=True, exist_ok=True)
    if ph == "holdout":
        if (out / "holdout.lock").exists() and "--reproduce" not in sys.argv: sys.exit("뒤 기간은 이미 열었다")
        A = pd.read_csv(out / "discovery.csv")
        with open(out / "holdout.lock", "a") as f: f.write(time.strftime("%Y-%m-%d %H:%M:%S\n"))
    F, days, cols, M, B, pre = prepare(d)
    E, S, PS = events(M, B, pre, F)
    D, PL = collect(E, S, PS, F, days, cols, cols.index("SPY"), PERIOD[ph])
    n = sum(PERIOD[ph][0] <= x <= PERIOD[ph][1] for x in days); R = summarize(D, PL, n)
    if ph == "holdout": R = verdict(A, R)
    D.to_csv(out / f"events_{ph}.csv", index=False); PL.to_csv(out / f"placebo_{ph}.csv", index=False); R.to_csv(out / f"{ph}.csv", index=False)
    pd.set_option("display.width", 250, "display.max_columns", 50)
    print(ph, "거래일", n, "종목", len(cols), f"{time.time() - t:.0f}초"); print(R.set_index("h").T.to_string(float_format=lambda v: f"{v:.4g}"))
