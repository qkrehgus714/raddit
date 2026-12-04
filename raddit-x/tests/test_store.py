import json
import sqlite3

from store import Store

T0 = 1_800_000_000


def tw(i, created=T0, likes=1, reposts=0, tags=("NVDA",)):
    return {"id": str(i), "created_at": created, "handle": f"u{i}", "text": f"t{i} $NVDA",
            "cashtags": list(tags), "likes": likes, "reposts": reposts}


def mk(tmp_path):
    s = Store(str(tmp_path / "x.db"))
    s.init()
    return s


def test_upsert_dedupes_and_counts_new(tmp_path):
    s = mk(tmp_path)
    assert s.upsert([tw(1), tw(2)], "NVDA", now=T0) == 2
    assert s.upsert([tw(2, likes=9), tw(3)], "NVDA", now=T0 + 60) == 1
    assert s.count() == 3
    g = s.get("2")
    assert g["likes"] == 9 and g["first_seen"] == T0 and g["last_seen"] == T0 + 60
    assert g["cashtags"] == ["NVDA"]


def test_missing_counts_do_not_overwrite(tmp_path):
    s = mk(tmp_path)
    s.upsert([tw(1, likes=5, reposts=2)], "NVDA", now=T0)
    s.upsert([tw(1, likes=None, reposts=None)], "NVDA", now=T0 + 1)
    g = s.get("1")
    assert (g["likes"], g["reposts"]) == (5, 2)


def test_same_tweet_from_two_queries(tmp_path):
    s = mk(tmp_path)
    s.upsert([tw(1, tags=("NVDA", "AMD"))], "NVDA", now=T0)
    assert s.upsert([tw(1, tags=("NVDA", "AMD"))], "amd", now=T0) == 0
    assert s.get("1")["queries"] == ["AMD", "NVDA"]


def test_purge_30_days_cascades(tmp_path):
    s = mk(tmp_path)
    now = T0 + 40 * 86400
    s.upsert([tw(1, created=T0), tw(2, created=now - 86400)], "NVDA", now=now)
    s.log_event("round", now=T0)
    s.log_event("round", now=now)
    assert s.purge(30, now=now) == 1
    assert s.get("1") is None and s.get("2") is not None
    with sqlite3.connect(s.path) as c:
        assert c.execute("SELECT COUNT(*) FROM tweet_queries").fetchone()[0] == 1
    assert len(s.events()) == 1


def test_events(tmp_path):
    s = mk(tmp_path)
    s.log_event("stop", "GME", "login_required", now=T0)
    assert s.events() == [{"ts": T0, "kind": "stop", "ticker": "GME", "detail": "login_required"}]
