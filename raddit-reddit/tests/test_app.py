"""RPC 응답 형식 — DB 조회만으로 응답, 기존 계약 유지."""
import importlib
import time

from fastapi.testclient import TestClient


def _load(tmp_path, monkeypatch, collect="0", key=None):
    monkeypatch.setenv("REDDIT_DB_PATH", str(tmp_path / "r.db"))
    monkeypatch.setenv("REDDIT_COLLECT", collect)
    if key is None:
        monkeypatch.delenv("RPC_KEY", raising=False)
    else:
        monkeypatch.setenv("RPC_KEY", key)
    import app as app_module
    return importlib.reload(app_module)


def test_rpc_returns_contract_shape_from_db(tmp_path, monkeypatch):
    app_module = _load(tmp_path, monkeypatch)
    now = int(time.time())
    with TestClient(app_module.app) as client:
        app_module.STORE.upsert([
            {"id": "a", "title": "Is $gme dead? GME holders", "subreddit": "wallstreetbets",
             "created_utc": now - 60, "url": "https://www.reddit.com/r/wallstreetbets/comments/a/"},
            {"id": "b", "title": "AMC", "subreddit": "stocks", "created_utc": now - 30,
             "url": "https://www.reddit.com/r/stocks/comments/b/"},
        ], fetched_at=now)
        r = client.get("/rpc/reddit-posts", params={"ticker": "gme", "limit": 15})
    assert r.status_code == 200
    assert r.json() == {
        "ticker": "GME",
        "posts": [{"title": "Is $gme dead? GME holders",
                   "url": "https://www.reddit.com/r/wallstreetbets/comments/a/",
                   "subreddit": "wallstreetbets", "ts": now - 60}],
        "latest_post_ts": now - 30,
    }


def test_rpc_empty_db_returns_empty_list_not_error(tmp_path, monkeypatch):
    app_module = _load(tmp_path, monkeypatch)
    with TestClient(app_module.app) as client:
        r = client.get("/rpc/reddit-posts", params={"ticker": "TNXP"})
    assert r.status_code == 200
    assert r.json() == {"ticker": "TNXP", "posts": [], "latest_post_ts": None}


def test_collector_disabled_does_not_start_thread(tmp_path, monkeypatch):
    app_module = _load(tmp_path, monkeypatch, collect="0")
    with TestClient(app_module.app) as client:
        assert app_module.COLLECTOR_THREAD is None
        h = client.get("/healthz").json()
    assert h["status"] == "ok" and h["collect"] is False


def test_rpc_key_still_enforced(tmp_path, monkeypatch):
    app_module = _load(tmp_path, monkeypatch, key="secret")
    with TestClient(app_module.app) as client:
        assert client.get("/rpc/reddit-posts", params={"ticker": "GME"}).status_code == 401
        ok = client.get("/rpc/reddit-posts", params={"ticker": "GME"},
                        headers={"X-RPC-Key": "secret"})
    assert ok.status_code == 200


def test_rpc_records_ticker_for_ticker_subreddit_collection(tmp_path, monkeypatch):
    app_module = _load(tmp_path, monkeypatch)
    with TestClient(app_module.app) as client:
        client.get("/rpc/reddit-posts", params={"ticker": "ionq"})
        assert app_module.STORE.wanted(since=int(time.time()) - 60, limit=10) == ["IONQ"]


def test_rpc_unauthorized_call_does_not_record_ticker(tmp_path, monkeypatch):
    app_module = _load(tmp_path, monkeypatch, key="k")
    with TestClient(app_module.app) as client:
        client.get("/rpc/reddit-posts", params={"ticker": "IONQ"})
        assert app_module.STORE.wanted(since=0, limit=10) == []


def test_rpc_still_answers_when_ticker_record_fails(tmp_path, monkeypatch):
    app_module = _load(tmp_path, monkeypatch)
    now = int(time.time())
    with TestClient(app_module.app) as client:
        app_module.STORE.upsert([{"id": "a", "title": "GME", "subreddit": "stocks", "created_utc": now - 60,
                                  "url": "https://www.reddit.com/r/stocks/comments/a/"}], fetched_at=now)

        def boom(*a, **k):
            raise app_module.sqlite3.OperationalError("database or disk is full")

        monkeypatch.setattr(app_module.STORE, "want", boom)
        r = client.get("/rpc/reddit-posts", params={"ticker": "GME"})
    assert r.status_code == 200 and len(r.json()["posts"]) == 1
