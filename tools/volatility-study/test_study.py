"""판정·비교군 규칙 확인 (python -m pytest tools/volatility-study)."""
import numpy as np, pandas as pd
import study as s


def test_surge_uses_market_adjusted_baseline_and_day_window():
    ts = np.arange(0, 10 * 86400, 3600.0); M = np.full((len(ts), 12), 20.0); M[-23:, 0] = 100   # 9일째 마감 정각 스냅샷은 9일째에 속한다
    cts = np.array([8.0, 9.0, 10.0]) * 86400
    tick = np.array([f"T{i}" for i in range(12)])
    A, S, _ = s.surge_days(ts, M, np.ones(M.shape, bool), tick, cts)
    assert A.all() and S[2, 0] and S.sum() == 1
    M[-23:] = 100                                  # 시장 전체가 같이 5배 → 급증 아님
    assert not s.surge_days(ts, M, np.ones(M.shape, bool), tick, cts)[1].any()


def test_no_judgement_without_48_snapshots():
    ts = np.arange(0, 40 * 3600, 3600.0); M = np.full((40, 2), 50.0)
    assert not s.surge_days(ts, M, np.ones(M.shape, bool), np.array(["A", "B"]), np.array([40 * 3600.0]))[0].any()


def test_features_do_not_leak_event_day_into_20d_average():
    d = [f"d{i:02}" for i in range(30)]; v = np.full(30, 100.0); v[25] = 1000
    P = {k: pd.DataFrame({"X": np.full(30, x)}, index=d) for k, x in zip("ohlc", (10., 11., 9., 10.))}; P["v"] = pd.DataFrame({"X": v}, index=d)
    Q = pd.DataFrame({"sharesOutstanding": [1e6]}, index=["X"])
    F, _ = s.features(P, P["c"], Q, pd.DataFrame({"ticker": [], "d": []}), d)
    assert F["vol0"][25, 0] == 10 and F["volume1"][25, 0] == 1 and F["volume1"][24, 0] == 10
    assert np.isclose(F["range3"][20, 0], .2) and np.isnan(F["range5"][25, 0])


def test_holm():
    assert np.allclose(s.holm([.01, .04, .03]), [.03, .06, .06])
