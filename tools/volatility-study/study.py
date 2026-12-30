"""언급 급증 첫날 이후 변동성·거래량 검증 (항목 90). 사용법과 입력은 README.md.

    python study.py <data 폴더> <출력 폴더> [--reps 2000] [--rule 10,8,3] [--match-prev]

--rule: 언급 하한, 평소와의 차이, 배수.  --match-prev: state 비교군을 사건 전날의 변동폭·거래량까지 맞춘다(민감도).

규칙 상수는 raddit-astro/src/lib/signals.ts SIGNAL · marketFactor.ts MARKET 과 같게 유지한다.
모든 매칭 변수는 사건일(D) 종가까지의 값만 쓴다. 결과 지표만 D+1 이후를 본다.
"""
import glob, json, sys
from pathlib import Path
import numpy as np, pandas as pd
from scipy import stats

K, DAY, MIN_SNAPS = 2, 86400, 48
MIN_M, MIN_DELTA, MIN_RATIO = 10, 8, 3            # '급증' 등급
MIN_B, MIN_N, CLAMP = 5, 10, (0.25, 4)            # 시장 배수
PREV = "--match-prev" in sys.argv
if "--rule" in sys.argv: MIN_M, MIN_DELTA, MIN_RATIO = map(float, sys.argv[sys.argv.index("--rule") + 1].split(","))
ONSET = 5                                         # 앞 5거래일에 급증이 없어야 '첫날'
NOISE = {"AG", "PB", "SF", "GLP", "ATS"}
WORD = set("IT ES YOU PR AGI ARR AM GOAT TIL ALL ONE ON SO BIG RUN LOVE DD CEO EV AI OPEN NOW IQ "
           "EU LINK DC API LOT MA GL IP GO AN BE DTE AAA".split())
HALF = {"2026-11-27", "2026-12-24"}               # 13:00 ET 조기 마감
H = (1, 3, 5)
METRICS = ("absret", "range", "volume")
rd = lambda p: pd.read_csv(p, keep_default_na=False, na_values=[""])


def load_prices(d):
    px = pd.concat([rd(f) for f in glob.glob(f"{d}/px_[0-9].csv.gz")])
    px["d"] = pd.to_datetime(px.ts, unit="s", utc=True).dt.tz_convert("America/New_York").dt.strftime("%Y-%m-%d")
    px = px.drop_duplicates(["ticker", "d"], keep="last")
    P = {k: px.pivot(index="d", columns="ticker", values=k).astype(float) for k in "ohlcv"}
    days = P["c"].index[P["c"]["SPY"].notna()]
    P = {k: v.loc[days] for k, v in P.items()}
    raw = P["c"].copy()                           # 그날 화면에 보였을 가격(분할 보정 되돌림) — $5 구분용
    for s in pd.concat([rd(f) for f in glob.glob(f"{d}/split_[0-9].csv")]).itertuples():
        if s.ticker in raw:
            sd = pd.Timestamp(s.ts, unit="s", tz="UTC").tz_convert("America/New_York").strftime("%Y-%m-%d")
            raw.loc[raw.index < sd, s.ticker] *= s.num / s.den
    return P, raw, list(days)


def close_ts(days):
    return np.array([pd.Timestamp(f"{d} {'13' if d in HALF else '16'}:00", tz="America/New_York").timestamp() for d in days])


def surge_days(ts, M, valid, tick, cts):
    """시간 스냅샷(ts×종목) → (판정 가능한 날, 급증한 날) 거래일×종목. 창은 (전일 마감, 당일 마감]."""
    cum = np.vstack([np.zeros(M.shape[1]), np.cumsum(np.where(valid, M, 0), 0)])
    cnt = np.vstack([np.zeros(M.shape[1]), np.cumsum(valid, 0)])
    lo, hi = np.searchsorted(ts, ts - 7 * DAY), np.searchsorted(ts, ts - DAY)
    n = cnt[hi] - cnt[lo]
    B = np.where(n >= MIN_SNAPS, (cum[hi] - cum[lo]) / np.maximum(n, 1), np.nan)
    ok = valid & ~np.isnan(B)
    use = ok & (B >= MIN_B) & ~np.isin(tick, list(NOISE))
    f = np.ones(len(ts))
    for i in range(len(ts)):
        if use[i].sum() >= MIN_N:
            f[i] = np.clip(np.median((M[i, use[i]] + K) / (B[i, use[i]] + K)), *CLAMP)
    Ba = B * f[:, None]
    hit = ok & (M >= MIN_M) & (M - Ba >= MIN_DELTA) & ((M + K) / (Ba + K) >= MIN_RATIO)
    day = np.searchsorted(cts, ts)                # ts <= cts[day]
    A, S, seen = (np.zeros((len(cts), M.shape[1]), bool) for _ in range(3))
    for i, d in enumerate(day):
        if d < len(cts):
            A[d] |= ok[i]; S[d] |= hit[i]; seen[d] |= ok[i] & ((M[i] > 0) | (B[i] > 0))
    return A, S, seen


def frames_snap(path):
    m = rd(path).pivot(index="ts", columns="ticker", values="mentions").sort_index()
    M = m.fillna(0).to_numpy(float)
    return m.index.to_numpy(float), M, np.ones(M.shape, bool), m.columns.to_numpy(str)


def frames_archive(d, until):
    """보관소(Arctic Shift) 시간별 언급 → 굴러가는 24시간 합 × 환산 비율. 18개 조합을 다 받은 시간만 유효."""
    b = rd(f"{d}/backfill.csv.gz"); b = b[(b.ratio.notna()) & (b["corr"] >= .6)].set_index("ticker")
    h, c = rd(f"{d}/bfhour.csv.gz"), rd(f"{d}/bfchunk.csv.gz")
    t0 = int(h.ts.min()) // DAY * DAY
    n = int((until - t0) // 3600)
    tick = sorted(set(b.index) & set(h.ticker))
    X, C = np.zeros((n, len(tick))), np.zeros((n, len(tick)))
    ix = {t: i for i, t in enumerate(tick)}
    h = h[h.ticker.isin(ix) & (h.ts < until)]
    np.add.at(X, (((h.ts - t0) // 3600).astype(int), h.ticker.map(ix)), h.n)
    for (t, s, k), g in c[c.ticker.isin(ix)].groupby(["ticker", "sub", "kind"]):
        cov = np.zeros(n, bool)
        for a, z in zip(g.after, g.before):
            cov[max(0, (a - t0) // 3600):max(0, (z - t0) // 3600)] = True
        C[:, ix[t]] += cov
    full = C >= 18
    r = lambda a: np.vstack([np.full((23, a.shape[1]), np.nan), np.lib.stride_tricks.sliding_window_view(a, 24, 0).sum(-1)])
    M = r(X) * b.loc[tick, "ratio"].to_numpy()
    valid = r(full.astype(float)) == 24
    ts = t0 + 3600.0 * np.arange(1, n + 1)        # 버킷이 끝난 시각
    return ts, np.nan_to_num(M), valid, np.array(tick)


def features(P, raw, Q, E, days):
    o, h, l, c, v = (P[k] for k in "ohlcv")
    pc = c.shift(1)
    rng = (h - l) / pc
    vavg = v.rolling(20, min_periods=15).mean().shift(1)       # 사건일 이전 20일
    F = {"rng0": rng, "vol0": v / vavg, "ret0": c / pc - 1, "price": raw,
         "rng20": rng.rolling(20, min_periods=15).mean().shift(1), "rng5": rng.rolling(5, min_periods=4).mean().shift(1),
         "mcap": c * Q.sharesOutstanding.reindex(c.columns), "vavg": vavg, "v": v}
    for k in H:
        r = c.shift(-k) / c - 1
        F[f"ret{k}"], F[f"absret{k}"] = r, r.abs()
        F[f"range{k}"] = sum(rng.shift(-i) for i in range(1, k + 1)) / k
        F[f"volume{k}"] = sum(v.shift(-i) for i in range(1, k + 1)) / k / vavg
    idx = {d: i for i, d in enumerate(days)}
    earn = pd.DataFrame(np.nan, index=c.index, columns=c.columns)
    known = [t for t in E.ticker.unique() if t in earn]
    earn[known] = 0.0
    col = {t: i for i, t in enumerate(earn.columns)}
    a = earn.to_numpy(copy=True)
    for t, d in zip(E.ticker, E.d):
        if t in col:
            i = np.searchsorted(days, d)                       # 발표일(휴장이면 다음 거래일)
            a[max(0, i - 5):i + 3, col[t]] = 1                 # D−2 ≤ 발표일 ≤ D+5
    F["earn"] = pd.DataFrame(a, index=c.index, columns=c.columns)
    return {k: x.to_numpy(float) for k, x in F.items()}, idx


def logs(x): return np.log(np.where(x > 0, x, np.nan))


def peers(F, di, j, pool, mode, k=5):
    """같은 날·같은 가격대($5) 종목 중 가까운 k 개. mode='size' 시총·가격, 'state' 는 여기에 그날까지의 변동폭·거래량·등락과 실적 주간까지."""
    side = (F["price"][di] < 5) == (F["price"][di, j] < 5)
    cand = pool[di] & side & ~np.isnan(F["price"][di])
    cand[j] = False
    X = [(logs(F["mcap"][di]), 1.0, 1.5), (logs(F["price"][di]), 1.0, 1.5)]
    if mode == "state":
        a, b = F["earn"][di], F["earn"][di, j]
        cand &= (a == b) if b == b else np.isnan(a)
        X = [(logs(F["mcap"][di]), 2.0, 2.5), (logs(F["price"][di]), 2.0, 9),
             (logs(F["rng20"][di]), .35, .6), (logs(F["rng5"][di]), .4, .7), (logs(F["rng0"][di]), .35, .6),
             (logs(F["vol0"][di]), .5, .9), (np.log1p(100 * np.abs(F["ret0"][di])), .6, 1.0)]
        if PREV: X += [(logs(F["rng0"][di - 1]), .35, .7), (logs(F["vol0"][di - 1]), .5, .9)]
    dist = np.zeros(cand.shape)
    for x, sc, cal in X:
        g = np.abs(x - x[j]); cand &= g <= cal; dist += (np.nan_to_num(g, nan=99) / sc) ** 2
    w = np.flatnonzero(cand)
    return w[np.argsort(dist[w])[:k]] if len(w) >= 2 else None


def build(F, days, col, src, A, S, seen, tick, eligible, rng_=None, placebo=False):
    """사건마다 자기 값과 세 비교군(self·size·state) 평균을 한 행으로."""
    nd, nt = len(days), len(col)
    a, s, sn = (np.zeros((nd, nt), bool) for _ in range(3))
    for q, t in enumerate(tick):
        if t in col: a[:, col[t]], s[:, col[t]], sn[:, col[t]] = A[:, q], S[:, q], seen[:, q]
    recent = np.zeros_like(s)                                  # 앞 ONSET 거래일 안에 급증
    for k in range(1, ONSET + 1): recent[k:] |= s[:-k]
    near = np.zeros_like(s)                                    # ±5거래일 안에 급증 (같은 종목 비교일 제외용)
    for k in range(-5, 6):
        near |= np.roll(s, k, 0) if k == 0 else (np.vstack([np.zeros((k, nt), bool), s[:-k]]) if k > 0 else np.vstack([s[-k:], np.zeros((-k, nt), bool)]))
    ev = s & ~recent & eligible
    pool = eligible & ~s & ~recent & (sn if src != "보관소" else True)
    if placebo:                                                # 급증이 아닌 종목-일을 같은 수만큼 무작위로 사건 취급
        i, j = np.nonzero(a & sn & ~near & eligible); w = rng_.choice(len(i), min(len(i), 1200), replace=False)
        L = list(zip(i[w], j[w]))
    else: L = list(zip(*np.nonzero(ev)))
    out = []
    ys = [f"{m}{h}" for m in METRICS + ("ret",) for h in H]
    for di, j in L:
        if np.isnan(F["range1"][di, j]) or np.isnan(F["rng20"][di, j]): continue
        r = dict(src=src, d=days[di], ticker=cols[j], **{k: F[k][di, j] for k in ("price", "mcap", "rng0", "vol0", "ret0", "rng20", "rng5", "earn")})
        cs = np.flatnonzero(a[:, j] & ~near[:, j] & eligible[:, j])
        G = {"self": (cs, np.full(len(cs), j)) if len(cs) >= 3 else None}
        for mode in ("size", "state"):
            p = peers(F, di, j, pool, mode); G[mode] = None if p is None else (np.full(len(p), di), p)
        for y in ys:
            r[y] = F[y][di, j]
            lg = y[:5] in ("range", "volum")
            for g, w in G.items():
                x = np.array([np.nan]) if w is None else F[y][w]
                x = x[~np.isnan(x)]
                r[f"{g}_{y}"] = x.mean() if len(x) else np.nan
                if lg: x = x[x > 0]; r[f"{g}_l_{y}"] = np.log(x).mean() if len(x) else np.nan
        for f in ("rng0", "vol0", "rng20", "rng5", "price", "mcap"):
            r[f"state_{f}"] = np.nan if G["state"] is None else np.nanmedian(F[f][G["state"]])
        r["state_aret0"] = np.nan if G["state"] is None else np.nanmedian(np.abs(F["ret0"][G["state"]]))
        for q in range(-5, 6):                                 # 그림용: 사건 전후 하루 변동폭·거래량의 '평소(20일) 대비 배수' (로그)
            if 0 <= di + q < nd:
                for g, w in {"ev": (di, np.array([j])), **{g: (di, G[g][1]) for g in ("size", "state") if G[g]}}.items():
                    for nm, x in (("rng", F["rng0"][di + q, w[1]] / F["rng20"][di, w[1]]), ("vol", F["v"][di + q, w[1]] / F["vavg"][di, w[1]])):
                        x = x[x > 0]; r[f"pf_{nm}_{g}_{q}"] = np.log(x).mean() if len(x) else np.nan
        for g in ("size", "state"):
            r[f"{g}_big1"] = np.nan if G[g] is None else np.mean(F["absret1"][G[g]] >= .05)
        out.append(r)
    return pd.DataFrame(out)


def effect(D, m, h, g, reps, rs):
    """배수(사건/비교군)와 95% CI. 변동폭·거래량은 기하평균 비, |수익률| 은 평균의 비. 수익률은 %p 차이.
    군집 부트스트랩을 주(週) 단위와 종목 단위로 각각 하고 넓은 쪽을 쓴다(같은 날·겹치는 5일 창의 상관)."""
    y, x = D[f"{m}{h}"].to_numpy(float), D[f"{g}_{m}{h}"].to_numpy(float)
    lg = m in ("range", "volume")
    if lg:
        y, x = logs(y), D[f"{g}_l_{m}{h}"].to_numpy(float)
    ok = ~np.isnan(y) & ~np.isnan(x); y, x, d = y[ok], x[ok], D[ok]
    n = len(y); r = dict(metric=m, h=h, vs=g, n=n, tickers=d.ticker.nunique(), weeks=0)
    if n < 10: return r
    est = lambda sy, sx, sn: (sy - sx) / sn if lg or m == "ret" else np.log(sy / sx)
    T = est(y.sum(), x.sum(), n); se = []
    wk = pd.to_datetime(d.d).dt.strftime("%G-%V").to_numpy()
    for cl in (wk, d.ticker.to_numpy()):
        _, c = np.unique(cl, return_inverse=True); G = c.max() + 1
        a = np.stack([np.bincount(c, z, G) for z in (y, x, np.ones(n))])
        w = rs.multinomial(G, np.full(G, 1 / G), size=reps)
        b = est(*(w @ a.T).T); se.append(np.nanstd(b))
    r["weeks"] = len(np.unique(wk)); s = max(se); q = stats.t.ppf(.975, max(1, r["weeks"] - 1))
    r["p"] = 2 * stats.t.sf(abs(T / s), max(1, r["weeks"] - 1))
    tr = (lambda z: 100 * z) if m == "ret" else np.exp
    r.update(est=tr(T), lo=tr(T - q * s), hi=tr(T + q * s), ev=np.exp(y.mean()) if lg else y.mean(), ct=np.exp(x.mean()) if lg else x.mean())
    return r


def holm(p):
    p = np.asarray(p, float); o = np.argsort(p); m = np.sum(~np.isnan(p)); a = np.full(len(p), np.nan); run = 0
    for i, k in enumerate(o[:m]): run = max(run, min(1, p[k] * (m - i))); a[k] = run
    return a


def regression(F, days, S_, A_, eligible):
    """종목-일 전체 패널: log 결과 ~ 급증 첫날 + 그날까지의 변동폭(1·5·20일)·거래량·|등락|·시총·가격·실적 + 날짜 고정효과.
    표준오차는 날짜·종목 이원 군집(CGM)."""
    rec = np.zeros_like(S_)
    for k in range(1, ONSET + 1): rec[k:] |= S_[:-k]
    use = A_ & eligible & ~rec
    di, j = np.nonzero(use); f = lambda k: F[k][di, j]
    X = np.column_stack([S_[di, j], logs(f("rng0")), logs(f("rng5")), logs(f("rng20")), logs(f("vol0")), np.log1p(100 * np.abs(f("ret0"))),
                         np.log1p(100 * np.abs(f("ret0"))) ** 2, logs(f("vol0")) ** 2, logs(f("mcap")), logs(f("price")), np.nan_to_num(f("earn")), np.isnan(f("earn"))]).astype(float)
    out = []
    for m in METRICS:
        for h in H:
            y = f(f"{m}{h}"); y = np.log(y + .005) if m == "absret" else logs(y)
            ok = ~np.isnan(X).any(1) & ~np.isnan(y); x, yy, dd, jj = X[ok], y[ok], di[ok], j[ok]
            dm = lambda z: z - (np.stack([np.bincount(dd, q, len(days)) for q in z.T], 1) / np.maximum(np.bincount(dd, minlength=len(days)), 1)[:, None])[dd]
            xd, yd = dm(x), dm(yy[:, None])[:, 0]
            iv = np.linalg.pinv(xd.T @ xd); be = iv @ xd.T @ yd; u = xd * (yd - xd @ be)[:, None]
            def meat(c):
                _, c = np.unique(c, return_inverse=True); s = np.stack([np.bincount(c, q) for q in u.T], 1); return s.T @ s
            V = iv @ (meat(dd) + meat(jj) - u.T @ u) @ iv; se = np.sqrt(V[0, 0]); g = len(np.unique(dd)); q = stats.t.ppf(.975, g - 1)
            out.append(dict(metric=m, h=h, n=len(yd), events=int(x[:, 0].sum()), est=np.exp(be[0]), lo=np.exp(be[0] - q * se), hi=np.exp(be[0] + q * se), p=2 * stats.t.sf(abs(be[0] / se), g - 1)))
    return pd.DataFrame(out)


if __name__ == "__main__":
    data, out = sys.argv[1], Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
    reps = int(sys.argv[sys.argv.index("--reps") + 1]) if "--reps" in sys.argv else 2000
    rs = np.random.default_rng(90)
    P, raw, days = load_prices(data)
    Q = rd(f"{data}/quote.csv.gz").set_index("symbol")
    E = pd.concat([rd(f) for f in glob.glob(f"{data}/earn_[0-9].csv.gz")]).dropna(subset=["ts"])
    nx = Q[(Q.quoteType == "EQUITY") & Q.earningsTimestamp.notna()].reset_index()
    E = pd.concat([E[["ticker", "ts"]], nx.rename(columns={"symbol": "ticker", "earningsTimestamp": "ts"})[["ticker", "ts"]]])
    E["d"] = pd.to_datetime(E.ts, unit="s", utc=True).dt.tz_convert("America/New_York").dt.strftime("%Y-%m-%d")
    F, _ = features(P, raw, Q, E, days)
    cols = list(P["c"].columns); col = {t: i for i, t in enumerate(cols)}
    good = np.array([Q.quoteType.get(t) == "EQUITY" and t not in NOISE and t not in WORD for t in cols])
    eligible = good[None, :] & ~np.isnan(F["rng20"]) & ~np.isnan(F["vol0"]) & (F["vavg"] > 0)
    cts = close_ts(days)
    live0 = pd.Timestamp("2026-12-04", tz="UTC").timestamp()
    SRC = {"가을": frames_snap(f"{data}/mention_local.csv.gz"), "12월": frames_snap(f"{data}/mention.csv.gz"), "보관소": frames_archive(data, live0)}
    J = {k: (*surge_days(*v, cts), v[3]) for k, v in SRC.items()}
    D = pd.concat([build(F, days, col, k, *v, eligible) for k, v in J.items()], ignore_index=True)
    PB = pd.concat([build(F, days, col, k, *J[k], eligible, rs, True) for k in ("가을", "12월")], ignore_index=True)
    D.to_csv(out / "events.csv", index=False)
    live = D[D.src != "보관소"]
    quiet = (live.ret0.abs() < .03) & (live.vol0 < 1.5)
    GR = {"실측 전체": live, "가을(8/31~10/28)": D[D.src == "가을"], "12월(dev)": D[D.src == "12월"], "보관소 추정(6~12월)": D[D.src == "보관소"],
          "$5 미만": live[live.price < 5], "$5 이상": live[live.price >= 5], "대형(시총 100억$ 이상)": live[live.mcap >= 1e10],
          "실적 주간": live[live.earn == 1], "실적 주간 아님": live[live.earn == 0],
          "당일 조용(|등락|<3%·거래량<1.5배)": live[quiet], "당일 이미 움직임": live[~quiet], "위약(무작위 비급증일)": PB}
    T = pd.DataFrame([dict(group=k, **effect(x, m, h, g, reps, rs)) for k, x in GR.items() for m in METRICS + ("ret",) for h in H for g in ("self", "size", "state")])
    w = (T.group == "실측 전체") & (T.metric != "ret"); T.loc[w, "p_holm"] = holm(T[w].p)
    T.to_csv(out / "effects.csv", index=False)
    full = lambda M, tick: (lambda z: [z.__setitem__((slice(None), col[t]), M[:, q]) for q, t in enumerate(tick) if t in col] and z)(np.zeros((len(days), len(cols)), bool))
    S_ = sum(full(J[k][1], J[k][3]) for k in ("가을", "12월")) > 0; A_ = sum(full(J[k][2], J[k][3]) for k in ("가을", "12월")) > 0
    RG = regression(F, days, S_, A_, eligible); RG.to_csv(out / "regression.csv", index=False)
    pd.set_option("display.width", 220, "display.max_rows", 500, "display.max_columns", 30)
    info = {k: dict(events=int((D.src == k).sum()), days=int(D[D.src == k].d.nunique()), first=D[D.src == k].d.min(), last=D[D.src == k].d.max(), judged_days=int(J[k][0].any(1).sum())) for k in J}
    print(json.dumps(info, ensure_ascii=False)); fm = lambda v: f"{v:.3g}"
    print(T[T.group.isin(["실측 전체", "위약(무작위 비급증일)"])].to_string(index=False, float_format=fm)); print(RG.to_string(index=False, float_format=fm))
    for k in ("실측 전체", "당일 조용(|등락|<3%·거래량<1.5배)", "당일 이미 움직임", "$5 미만", "$5 이상"):   # 다음 날 5% 이상 움직인 비율
        for g in ("size", "state"):
            x = GR[k].dropna(subset=["absret1", f"{g}_big1"]); a, b = (x.absret1 >= .05).to_numpy(float), x[f"{g}_big1"].to_numpy()
            se = []
            for cl in (pd.to_datetime(x.d).dt.strftime("%G-%V"), x.ticker):
                c = pd.factorize(cl)[0]; n = c.max() + 1; w = rs.multinomial(n, np.full(n, 1 / n), size=reps)
                se.append(np.std((w @ np.bincount(c, a - b, n)) / (w @ np.bincount(c, minlength=n))))
            q = stats.t.ppf(.975, max(1, pd.to_datetime(x.d).dt.strftime("%G-%V").nunique() - 1)) * max(se); d = (a - b).mean()
            print(f"|r1|>=5% {k} vs {g}: {a.mean():.1%} / {b.mean():.1%} 차 {100*d:.1f}%p [{100*(d-q):.1f}, {100*(d+q):.1f}] n={len(x)}")
    print("요약", {k: (len(x), x.state_range1.notna().sum()) for k, x in GR.items()})
    m = live[live.state_rng0.notna()]
    print("균형(중앙값) 사건/state:", {f: (round(float(m[f].median()), 4), round(float(m["state_" + f].median()), 4)) for f in ("rng0", "vol0", "rng20", "rng5", "price", "mcap")}, "aret0", m.ret0.abs().median(), m.state_aret0.median())
