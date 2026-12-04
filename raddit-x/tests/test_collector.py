import json

import collector as C
import xparse as X
from store import Store


def test_top_tickers_dedupes_and_limits():
    body = json.dumps({"results": [{"ticker": "nvda"}, {"ticker": "SPY"}, {"ticker": "NVDA"},
                                   {"ticker": "AMD"}]}).encode()
    assert C.top_tickers(2, fetch=lambda u: body) == ["NVDA", "SPY"]
    assert C.top_tickers(10, fetch=lambda u: body) == ["NVDA", "SPY", "AMD"]


def test_search_url_is_live_cashtag():
    assert C.search_url("BRK.B") == "https://x.com/search?q=%24BRK.B&src=typed_query&f=live"


class FakePage:
    url = "https://x.com/search"


def test_run_round_stops_on_login_wall(tmp_path, monkeypatch):
    s = Store(str(tmp_path / "x.db")); s.init()
    calls = []

    def fake_scan(page, ticker, screens):
        calls.append(ticker)
        if ticker == "B":
            return C.TickerResult(ticker, X.LOGIN_REQUIRED, error="Sign in to X"), []
        return C.TickerResult(ticker, X.OK, seen=1), [
            {"id": ticker, "created_at": 2_000_000_000, "handle": "h", "text": "", "cashtags": [],
             "likes": None, "reposts": None}]

    monkeypatch.setattr(C, "scan_ticker", fake_scan)
    sleeps = []
    rr = C.run_round(FakePage(), s, C.Config(), ["A", "B", "C"], sleep=sleeps.append)
    assert calls == ["A", "B"] and rr.stopped == X.LOGIN_REQUIRED
    assert rr.tickers[0].new == 1 and len(sleeps) == 1
    assert 20 <= sleeps[0] <= 55
    kinds = [e["kind"] for e in s.events()]
    assert kinds == ["stop", "round"]


def test_run_round_stops_after_two_consecutive_errors(tmp_path, monkeypatch):
    s = Store(str(tmp_path / "x.db")); s.init()
    states = {"A": X.ERROR, "B": X.OK, "C": X.ERROR, "D": X.UNKNOWN, "E": X.OK}
    monkeypatch.setattr(C, "scan_ticker", lambda p, t, n: (C.TickerResult(t, states[t]), []))
    rr = C.run_round(FakePage(), s, C.Config(), list("ABCDE"), sleep=lambda _: None)
    assert [t.ticker for t in rr.tickers] == list("ABCD") and rr.stopped == "repeated_errors"


def test_data_dir_env(monkeypatch, tmp_path):
    monkeypatch.setenv("RADDIT_X_HOME", str(tmp_path))
    assert C.data_dir() == tmp_path
    assert C.Config().profile_dir() == tmp_path / "profile"
