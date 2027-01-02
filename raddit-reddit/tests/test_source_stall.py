"""수집 원천이 멈췄을 때(2026-12-18 Arctic Shift 중단) — 마지막 글 시각 보존, 대기 늘리기, 복구 뒤 이어받기."""
import sqlite3
import time

import pytest

import collector
import reddit
from test_app import _load
from test_collector import DAY, NOW, FakeAPI, _db, _nosleep, _raw
from fastapi.testclient import TestClient


def _posts(*raws):
    return reddit.parse_posts({"data": list(raws)})


# --- 마지막 글 시각 ---

def test_latest_post_survives_purge(tmp_path):
    s = _db(tmp_path)
    s.upsert(_posts(_raw("a", NOW - 100), _raw("b", NOW - 50)), fetched_at=NOW)
    s.purge(retention_days=30, now=NOW + 40 * DAY)
    assert s.count() == 0
    assert s.latest_post() == NOW - 50


def test_latest_post_never_goes_back(tmp_path):
    s = _db(tmp_path)
    s.upsert(_posts(_raw("new", NOW - 50)), fetched_at=NOW)
    s.upsert(_posts(_raw("old", NOW - 5000)), fetched_at=NOW)
    assert s.latest_post() == NOW - 50


def test_latest_post_ignores_future_timestamps(tmp_path):
    # 잘못된 미래 시각이 한 번 들어오면 영영 '정상'으로 보인다
    s = _db(tmp_path)
    s.upsert(_posts(_raw("ok", NOW - 50), _raw("bad", NOW + 9 * DAY)), fetched_at=NOW)
    assert s.latest_post() == NOW - 50


def test_existing_db_is_seeded_with_current_max(tmp_path):
    s, now = _db(tmp_path), int(time.time())
    s.upsert(_posts(_raw("a", now - 100), _raw("b", now - 50)), fetched_at=now)
    with sqlite3.connect(s.path) as conn:  # 이 기능이 없던 때의 DB
        conn.execute("DELETE FROM meta WHERE key = 'latest_post'")
    assert s.latest_post() is None
    s.init()
    assert s.latest_post() == now - 50


def test_empty_db_has_no_latest_post(tmp_path):
    assert _db(tmp_path).latest_post() is None


def test_rpc_and_healthz_report_latest_post(tmp_path, monkeypatch):
    app_module = _load(tmp_path, monkeypatch)
    ts = int(time.time()) - 12 * DAY
    with TestClient(app_module.app) as client:
        app_module.STORE.upsert(_posts(_raw("a", ts, title="GME")), fetched_at=ts + 60)
        assert client.get("/rpc/reddit-posts", params={"ticker": "XRX"}).json() == {
            "ticker": "XRX", "posts": [], "latest_post_ts": ts}
        assert client.get("/healthz").json()["latest_post_ts"] == ts


# --- 모두 실패하면 대기를 늘린다 ---

def _waits(results, period=600):
    """collect 가 results 를 차례로 돌려줄 때 run_forever 가 쉰 시간(초, 반올림)."""
    waits, it = [], iter(results)

    def collect(*_a, **_k):
        r = next(it, None)
        if r is None:
            raise SystemExit
        if isinstance(r, Exception):
            raise r
        return r

    with pytest.raises(SystemExit):
        collector.run_forever(None, ["stocks"], period=period, collect=collect,
                              sleep=lambda x: waits.append(round(x)))
    return waits


DOWN, UP = {"all_failed": True}, {"all_failed": False}


def test_wait_doubles_up_to_six_hours_while_everything_fails():
    assert _waits([DOWN] * 8) == [600, 1200, 2400, 4800, 9600, 19200, 21600, 21600]


def test_wait_returns_to_period_after_recovery():
    assert _waits([DOWN, DOWN, DOWN, UP, DOWN]) == [600, 1200, 2400, 600, 600]


def test_unexpected_exception_does_not_stretch_wait():
    assert _waits([RuntimeError("db"), RuntimeError("db"), RuntimeError("db")]) == [600, 600, 600]


def test_wait_never_shorter_than_a_long_period():
    assert _waits([DOWN, DOWN], period=30000) == [30000, 30000]


def test_all_failed_only_when_no_base_subreddit_answers(tmp_path):
    s = _db(tmp_path)
    run = lambda api: collector.collect_once(s, ["a", "b"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert run(FakeAPI({}, fail_subs={"a", "b"}))["all_failed"] is True
    assert run(FakeAPI({}, fail_subs={"a"}))["all_failed"] is False
    assert run(FakeAPI({}))["all_failed"] is False


def test_ticker_subreddits_are_not_tried_while_source_is_down(tmp_path):
    # 시도하면 처음 조회된 종목이 '탐색 실패'로 적혀 복구 뒤에도 하루를 더 기다린다
    s = _db(tmp_path)
    s.want("IONQ", now=NOW)
    api = FakeAPI({}, fail_subs={"stocks", "IONQ", "IONQ_Stock"})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert [c[0] for c in api.calls] == ["stocks"]
    assert s.sub_status("IONQ", "IONQ") is None


# --- 복구 뒤 이어받기 ---

def test_catch_up_after_recovery_fills_whole_gap_even_if_interrupted(tmp_path):
    s = _db(tmp_path)
    old = [_raw("old", NOW - 12 * DAY)]
    collector.collect_once(s, ["stocks"], fetch_page=FakeAPI({"stocks": old}), now=NOW - 12 * DAY + 60,
                           sleep=_nosleep)
    gap = [_raw(f"g{i}", NOW - 60 - i * 3600) for i in range(250)]
    api, n = FakeAPI({"stocks": old + gap}), {"n": 0}

    def flaky(subreddit, after, before, limit):
        n["n"] += 1
        if n["n"] == 2:  # 최신 100건만 받고 다시 끊김
            raise reddit.ArchiveError("끊김")
        return api(subreddit, after, before, limit)

    collector.collect_once(s, ["stocks"], fetch_page=flaky, now=NOW, sleep=_nosleep)
    assert s.count() == 101
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + 600, sleep=_nosleep)
    assert s.count() == 251
    api.calls.clear()  # 다 메운 뒤에는 평소처럼 겹침 구간만
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + 1200, overlap=3600, sleep=_nosleep)
    assert api.calls[0][1] == NOW - 60 - 3600


def test_recovery_after_retention_expired_refills_retention_window(tmp_path):
    s = _db(tmp_path)
    collector.collect_once(s, ["stocks"], fetch_page=FakeAPI({"stocks": [_raw("old", NOW - 40 * DAY)]}),
                           now=NOW - 40 * DAY + 60, sleep=_nosleep)
    s.purge(retention_days=30, now=NOW)
    assert s.count() == 0
    api = FakeAPI({"stocks": [_raw("n", NOW - 20 * DAY)]})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert api.calls[0][1] == NOW - 30 * DAY and s.count() == 1
