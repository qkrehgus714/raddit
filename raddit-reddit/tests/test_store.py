"""SQLite 저장소 — upsert, 보존 정리, 티커 조회."""
import store

NOW = 1_800_000_000
DAY = 86400


def _p(id, title, ts, sub="stocks"):
    return {"id": id, "title": title, "subreddit": sub, "created_utc": ts,
            "url": f"https://www.reddit.com/r/{sub}/comments/{id}/"}


def _db(tmp_path):
    s = store.Store(str(tmp_path / "r.db"))
    s.init()
    return s


def test_query_filters_by_ticker_newest_first_with_rpc_shape(tmp_path):
    s = _db(tmp_path)
    s.upsert([
        _p("a", "GME old", NOW - 3 * DAY),
        _p("b", "$GME new", NOW - DAY, sub="wallstreetbets"),
        _p("c", "AMC only", NOW - DAY),
        _p("d", "GMENTS noise", NOW - DAY),
    ], fetched_at=NOW)
    posts = s.query("GME", limit=15, now=NOW)
    assert posts == [
        {"title": "$GME new", "url": "https://www.reddit.com/r/wallstreetbets/comments/b/",
         "subreddit": "wallstreetbets", "ts": NOW - DAY},
        {"title": "GME old", "url": "https://www.reddit.com/r/stocks/comments/a/",
         "subreddit": "stocks", "ts": NOW - 3 * DAY},
    ]


def test_query_respects_limit(tmp_path):
    s = _db(tmp_path)
    s.upsert([_p(str(i), f"GME {i}", NOW - i * 60) for i in range(10)], fetched_at=NOW)
    assert [p["title"] for p in s.query("GME", limit=3, now=NOW)] == ["GME 0", "GME 1", "GME 2"]


def test_query_limit_applies_after_regex_filter(tmp_path):
    # SQL 사전필터(LIKE)에 걸린 오탐이 limit 을 잡아먹으면 안 된다
    s = _db(tmp_path)
    s.upsert([_p(f"n{i}", f"GMENTS {i}", NOW - i) for i in range(20)]
             + [_p("real", "GME real", NOW - 1000)], fetched_at=NOW)
    assert [p["title"] for p in s.query("GME", limit=3, now=NOW)] == ["GME real"]


def test_upsert_is_idempotent(tmp_path):
    s = _db(tmp_path)
    s.upsert([_p("a", "GME", NOW)], fetched_at=NOW)
    s.upsert([_p("a", "GME edited", NOW)], fetched_at=NOW + 1)
    assert [p["title"] for p in s.query("GME", 15, now=NOW)] == ["GME edited"]


def test_delete_ids_removes_posts_later_marked_removed(tmp_path):
    s = _db(tmp_path)
    s.upsert([_p("a", "GME", NOW), _p("b", "GME 2", NOW)], fetched_at=NOW)
    s.delete_ids(["a", "zzz"])
    assert [p["title"] for p in s.query("GME", 15, now=NOW)] == ["GME 2"]


def test_purge_drops_posts_older_than_retention(tmp_path):
    s = _db(tmp_path)
    s.upsert([_p("old", "GME old", NOW - 31 * DAY), _p("new", "GME new", NOW - 29 * DAY)],
             fetched_at=NOW)
    assert s.purge(retention_days=30, now=NOW) == 1
    assert [p["title"] for p in s.query("GME", 15, now=NOW)] == ["GME new"]


def test_query_ignores_posts_outside_retention_even_before_purge(tmp_path):
    s = _db(tmp_path)
    s.upsert([_p("old", "GME old", NOW - 40 * DAY)], fetched_at=NOW)
    assert s.query("GME", 15, now=NOW, retention_days=30) == []


def test_latest_created_per_subreddit(tmp_path):
    s = _db(tmp_path)
    assert s.latest_created("stocks") is None
    s.upsert([_p("a", "x", NOW - 100), _p("b", "y", NOW - 5), _p("c", "z", NOW, sub="investing")],
             fetched_at=NOW)
    assert s.latest_created("stocks") == NOW - 5


def test_meta_roundtrip(tmp_path):
    s = _db(tmp_path)
    assert s.get_meta("last_success") is None
    s.set_meta("last_success", "123")
    assert s.get_meta("last_success") == "123"


def test_reopen_keeps_data(tmp_path):
    s = _db(tmp_path)
    s.upsert([_p("a", "GME", NOW)], fetched_at=NOW)
    s2 = store.Store(str(tmp_path / "r.db"))
    s2.init()
    assert len(s2.query("GME", 15, now=NOW)) == 1


def test_missing_parent_dir_is_created(tmp_path):
    s = store.Store(str(tmp_path / "sub" / "dir" / "r.db"))
    s.init()
    assert s.query("GME", 15, now=NOW) == []
