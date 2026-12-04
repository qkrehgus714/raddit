import collector as C
import measure
from store import Store


def test_summarize(tmp_path):
    s = Store(str(tmp_path / "x.db")); s.init()
    since = 1_800_000_000
    s.upsert([{"id": "1", "created_at": since - 600, "handle": "a", "text": "", "cashtags": [],
               "likes": None, "reposts": None}], "NVDA", now=since + 60)
    s.upsert([{"id": "0", "created_at": since - 9999, "handle": "a", "text": "", "cashtags": [],
               "likes": None, "reposts": None}], "NVDA", now=since - 100)  # 실측 전 글은 제외
    r1 = C.RoundResult(started=since, elapsed_s=100,
                       tickers=[C.TickerResult("NVDA", "ok", seen=5, new=1, load_s=2.0, span_s=180),
                                C.TickerResult("GME", "error", error="boom", load_s=9.0)])
    r2 = C.RoundResult(started=since + 1800, elapsed_s=50, stopped="rate_limited",
                       tickers=[C.TickerResult("NVDA", "rate_limited", error="Rate limit")])
    out = measure.summarize([r1, r2], s.path, since)
    assert out["total_seen"] == 5 and out["total_new"] == 1 and out["new_per_round_avg"] == 0.5
    assert out["page_load_s"]["p50"] == 2.0
    assert out["freshness_min"]["p50"] == 11.0
    assert out["new_by_ticker"] == {"NVDA": 1}
    assert [e["ticker"] for e in out["errors"]] == ["GME", "NVDA"]
    assert out["stopped"] == "rate_limited"
    assert out["span_min"]["p50"] == 3.0 and out["span_by_ticker_min"] == {"NVDA": [3.0]}
    assert out["coverage_p50"] == 0.1
