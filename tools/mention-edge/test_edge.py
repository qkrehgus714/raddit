"""python -m pytest tools/mention-edge"""
import numpy as np, pandas as pd
import edge as e


def world(nd=330, nt=60, seed=1):
    rs = np.random.default_rng(seed); days = [str(x.date()) for x in pd.bdate_range("2019-01-02", periods=nd)]; cols = ["SPY"] + [f"T{i}" for i in range(1, nt)]
    r = rs.normal(0, .02, (nd, nt)); c = 20 * np.exp(np.cumsum(r, 0)); o = np.vstack([c[:1], c[:-1]]) * np.exp(rs.normal(0, .003, (nd, nt)))
    P = {k: pd.DataFrame(v, days, cols) for k, v in dict(o=o, h=np.maximum(o, c) * 1.01, l=np.minimum(o, c) * .99, c=c, v=np.full((nd, nt), 1e6)).items()}
    M = rs.poisson(6, (nd, nt)).astype(float); B = np.full((nd, nt), 6.); pre = rs.poisson(4, (nd, nt)).astype(float)
    return P, days, cols, M, B, pre


def feats(P): F = e.features(P, P["c"]); F["etf"] = np.arange(P["c"].shape[1]) == 0; return F


def test_events_do_not_see_the_future():
    P, days, cols, M, B, pre = world(); rs = np.random.default_rng(2); M[rs.random(M.shape) < .02] = 60; pre[rs.random(M.shape) < .02] = 50
    a = e.events(M, B, pre, feats(P), 3)[0]; cut = 200
    P2 = {k: v.copy() for k, v in P.items()}; M2, pre2 = M.copy(), pre.copy()
    for k in P2: P2[k].iloc[cut + 1:] *= 3
    M2[cut + 1:] = 99; pre2[cut + 1:] = 99
    b = e.events(M2, B, pre2, feats(P2), 3)[0]
    for h in a: assert (a[h][:cut + 1] == b[h][:cut + 1]).all(), h
    assert a["H5"].sum() > 10 and a["H3"].sum() > 0 and a["H4"].sum() + a["H4fast"].sum() > 10


def test_h5_uses_only_what_is_known_at_the_open():
    P, days, cols, M, B, pre = world(); pre[150, 5] = 50; F = feats(P); a = e.events(M, B, pre, F, 30)[0]["H5"]
    P2 = {k: v.copy() for k, v in P.items()}
    for k in "hlcv": P2[k].iloc[150] *= 2
    M2 = M.copy(); M2[150] = 99
    assert a[150, 5] and (e.events(M2, B, pre, feats(P2), 30)[0]["H5"][150] == a[150]).all()
    X, _ = e.match_space(F, "H5"); X2, _ = e.match_space(feats(P2), "H5")
    for (x, _, _), (y, _, _) in zip(X, X2): assert np.allclose(x[150], y[150], equal_nan=True)


def test_mention_windows():
    days = ["2019-01-14", "2019-01-15"]; k = int((e.et("2019-01-15", "16:00") - e.T0) / 3600)
    h = pd.DataFrame({"ticker": "A", "h": [k - 25, k - 24, k - 1, k, k + 500], "n": [100, 1, 2, 50, 1]})
    M, B, pre = e.mention_frames(h, ["A"], days)
    assert M[1, 0] == 3                                                    # 마감 뒤 언급과 24시간 넘은 언급은 뺀다
    x = np.zeros(k + 600); x[h.h] = h.n; m24 = [x[i - 24:i].sum() for i in range(k - 168, k - 24)]
    assert np.isclose(B[1, 0], np.mean(m24))
    p = int((e.et("2019-01-15", "09:00") - e.T0) / 3600); assert pre[1, 0] == x[p - 17:p].sum()


def test_outcome_enters_next_open_and_drops_bad_prices():
    P, *_ = world(); F = feats(P); r = e.outcome(F, 1, 5)
    assert np.isclose(r[100, 3], P["c"].iloc[105, 3] / P["o"].iloc[101, 3] - 1) and np.isnan(r[-3, 3])
    F["bad"][103, 3] = True; assert np.isnan(e.outcome(F, 1, 5)[100, 3])


def test_planted_effect_is_found_and_null_is_not():
    P, days, cols, M, B, pre = world(400, 150, 3); rs = np.random.default_rng(4); hit = rs.random(M.shape) < .006; hit[:, 0] = False; M[hit] = 80
    hit[:30] = False; res = {}
    for eff in (0, -.05):
        Q = {k: v.copy() for k, v in P.items()}
        if eff:
            f = np.ones(M.shape)
            for d, j in zip(*np.nonzero(hit)):
                if d + 3 < len(days): f[d + 3:, j] *= 1 + eff
            for k in "ohlc": Q[k] = Q[k] * f
        F = feats(Q); E, S, PS = e.events(M, B, pre, F, 30); first = S & ~e.within(S, 5); first[:30] = False
        D, PL = e.collect({"H1": first}, S, PS, F, days, cols, 0, ("2019-01-01", "2020-12-31")); g = D.dropna(subset=["ab_main"])
        res[eff] = e.test([(g.ab_main.to_numpy(), pd.to_datetime(g.d).dt.strftime("%G-%V").to_numpy(), g.ticker.to_numpy())], 500, rs)
    assert abs(res[0]["t"]) < 3 and abs(res[-.05]["est"] - .05) < .02 and res[-.05]["t"] > 4


def test_cost_and_holm():
    assert e.cost(2e8, 50, 5, True) == (.001, .05 * 5 / 252) and e.cost(5e6, 3, 10, False) == (.015, 0)
    assert np.allclose(e.holm([.01, .04, .03]), [.03, .06, .06])
