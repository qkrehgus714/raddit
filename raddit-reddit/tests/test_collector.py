"""수집 루프 — 페이지네이션, 422 재시도, 실패 내성."""
import email.message
import urllib.error

import pytest

import collector
import reddit
import store

NOW = 1_800_000_000
DAY = 86400


def _raw(id, ts, sub="stocks", title=None, **kw):
    d = {"id": id, "title": title or f"T {id}", "subreddit": sub, "created_utc": ts,
         "permalink": f"/r/{sub}/comments/{id}/x/", "selftext": "", "author": "a",
         "removed_by_category": None}
    d.update(kw)
    return d


def _db(tmp_path):
    s = store.Store(str(tmp_path / "r.db"))
    s.init()
    return s


class FakeAPI:
    """subreddit 별 글 목록으로 Arctic Shift 의 sort=desc 페이지를 흉내."""

    def __init__(self, posts_by_sub, fail_subs=()):
        self.posts = posts_by_sub
        self.fail_subs = set(fail_subs)
        self.calls = []

    def __call__(self, subreddit, after, before, limit):
        self.calls.append((subreddit, after, before))
        if subreddit in self.fail_subs:
            raise reddit.ArchiveError("boom")
        items = [p for p in self.posts.get(subreddit, [])
                 if p["created_utc"] > after and (before is None or p["created_utc"] < before)]
        items.sort(key=lambda p: p["created_utc"], reverse=True)
        return {"data": items[:limit]}


def _nosleep(_):
    return None


def test_backfill_paginates_until_cutoff(tmp_path):
    s = _db(tmp_path)
    posts = [_raw(f"p{i}", NOW - i * 3600) for i in range(250)]  # 약 10일치
    api = FakeAPI({"stocks": posts})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, page_limit=100,
                           retention_days=30, sleep=_nosleep)
    assert s.count() == 250
    assert len(api.calls) == 3
    assert api.calls[0][1] == NOW - 30 * DAY
    assert api.calls[0][2] is None and api.calls[1][2] == NOW - 99 * 3600


def test_incremental_starts_after_latest_minus_overlap(tmp_path):
    s = _db(tmp_path)
    s.upsert(reddit.parse_posts({"data": [_raw("old", NOW - 7200)]}), fetched_at=NOW)
    s.set_meta("backfilled:stocks", str(NOW - 600))
    api = FakeAPI({"stocks": [_raw("new", NOW - 60), _raw("old", NOW - 7200)]})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, overlap=3 * 3600,
                           sleep=_nosleep)
    assert api.calls[0][1] == NOW - 7200 - 3 * 3600
    assert s.count() == 2


def test_interrupted_backfill_resumes_full_range(tmp_path):
    # 백필 도중 끊겨(재배포 등) 최신 글만 저장된 상태 → 다음 주기는 보존 기간 전체를 다시 받는다
    s = _db(tmp_path)
    posts = [_raw(f"p{i}", NOW - i * 3600) for i in range(250)]
    api = FakeAPI({"stocks": posts}, fail_subs=set())
    calls = {"n": 0}

    def flaky(subreddit, after, before, limit):
        calls["n"] += 1
        if calls["n"] == 2:
            raise reddit.ArchiveError("끊김")
        return api(subreddit, after, before, limit)

    collector.collect_once(s, ["stocks"], fetch_page=flaky, now=NOW, sleep=_nosleep)
    assert s.count() == 100
    api.calls.clear()
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + 600, sleep=_nosleep)
    assert api.calls[0][1] == NOW + 600 - 30 * DAY
    assert s.count() == 250
    api.calls.clear()
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + 1200, overlap=3600,
                           sleep=_nosleep)
    assert api.calls[0][1] == NOW - 3600  # 백필 완료 후에는 증분


def test_post_removed_after_first_fetch_is_deleted_in_overlap(tmp_path):
    s = _db(tmp_path)
    s.upsert(reddit.parse_posts({"data": [_raw("x", NOW - 600, title="GME")]}), fetched_at=NOW)
    api = FakeAPI({"stocks": [_raw("x", NOW - 600, title="GME", selftext="[removed]",
                                   removed_by_category="moderator")]})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert s.query("GME", 15, now=NOW) == []


def test_page_full_of_removed_posts_still_paginates(tmp_path):
    s = _db(tmp_path)
    posts = [_raw(f"r{i}", NOW - i * 60, selftext="[removed]") for i in range(100)]
    posts += [_raw("keep", NOW - 200 * 60)]
    api = FakeAPI({"stocks": posts})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, page_limit=100,
                           sleep=_nosleep)
    assert s.count() == 1


def test_one_subreddit_failure_does_not_stop_others(tmp_path):
    s = _db(tmp_path)
    api = FakeAPI({"investing": [_raw("i1", NOW - 60, sub="investing")]}, fail_subs={"stocks"})
    result = collector.collect_once(s, ["stocks", "investing"], fetch_page=api, now=NOW,
                                    sleep=_nosleep)
    assert s.count() == 1
    assert result["errors"] == ["stocks"]


def test_failure_keeps_existing_data(tmp_path):
    s = _db(tmp_path)
    s.upsert(reddit.parse_posts({"data": [_raw("x", NOW - 600, title="GME")]}), fetched_at=NOW)
    collector.collect_once(s, ["stocks"], fetch_page=FakeAPI({}, fail_subs={"stocks"}), now=NOW,
                           sleep=_nosleep)
    assert len(s.query("GME", 15, now=NOW)) == 1


def test_collect_once_purges_old_posts_and_records_success(tmp_path):
    s = _db(tmp_path)
    s.upsert(reddit.parse_posts({"data": [_raw("old", NOW - 40 * DAY)]}), fetched_at=NOW)
    collector.collect_once(s, ["stocks"], fetch_page=FakeAPI({}), now=NOW, sleep=_nosleep)
    assert s.count() == 0
    assert s.get_meta("last_success") == str(NOW)


def test_requests_are_spaced(tmp_path):
    s = _db(tmp_path)
    slept = []
    collector.collect_once(s, ["a", "b", "c"], fetch_page=FakeAPI({}), now=NOW,
                           interval=2.5, sleep=slept.append)
    assert slept == [2.5, 2.5]


def test_page_cap_bounds_a_single_subreddit(tmp_path):
    s = _db(tmp_path)
    posts = [_raw(f"p{i}", NOW - i * 60) for i in range(1000)]
    api = FakeAPI({"stocks": posts})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, page_limit=100,
                           max_pages=3, sleep=_nosleep)
    assert len(api.calls) == 3


def test_rate_limit_aborts_rest_of_cycle(tmp_path):
    s = _db(tmp_path)

    def api(subreddit, after, before, limit):
        raise reddit.RateLimited(5)

    result = collector.collect_once(s, ["a", "b"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert result["errors"] == ["a"]
    assert result["rate_limited"] is True


def test_loop_survives_unexpected_exception(tmp_path):
    s = _db(tmp_path)
    calls = []

    def boom(*a, **k):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("unexpected")
        raise SystemExit  # 두 번째 바퀴에서 루프 탈출

    with pytest.raises(SystemExit):
        collector.run_forever(s, ["stocks"], period=1, collect=boom, sleep=_nosleep)
    assert len(calls) == 2


# --- HTTP 클라이언트 (fetch_page) ---

class FakeResp:
    def __init__(self, body):
        self.body = body

    def read(self):
        return self.body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _http_error(code, headers=None):
    msg = email.message.Message()
    for k, v in (headers or {}).items():
        msg[k] = v
    return urllib.error.HTTPError("u", code, "x", msg, None)


def test_fetch_page_retries_422_then_succeeds(monkeypatch):
    outcomes = [_http_error(422), _http_error(422), FakeResp(b'{"data": []}')]
    seen = []

    def fake_urlopen(req, timeout):
        seen.append(req)
        o = outcomes.pop(0)
        if isinstance(o, Exception):
            raise o
        return o

    monkeypatch.setattr(reddit.urllib.request, "urlopen", fake_urlopen)
    sleeps = []
    out = reddit.fetch_page("stocks", after=1, before=None, limit=100, sleep=sleeps.append)
    assert out == {"data": []}
    assert len(seen) == 3 and len(sleeps) == 2
    assert seen[0].get_header("User-agent").startswith("raddit-reddit/")
    url = seen[0].full_url
    assert "/api/posts/search?" in url
    assert "subreddit=stocks" in url and "sort=desc" in url and "after=1" in url
    assert "title=" not in url and "query=" not in url and "selftext=" not in url


def test_fetch_page_gives_up_after_short_retries(monkeypatch):
    calls = []

    def fake_urlopen(req, timeout):
        calls.append(1)
        raise _http_error(422)

    monkeypatch.setattr(reddit.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(reddit.ArchiveError):
        reddit.fetch_page("stocks", after=1, before=None, limit=100, sleep=_nosleep)
    assert len(calls) == 3


def test_fetch_page_429_does_not_retry(monkeypatch):
    calls = []

    def fake_urlopen(req, timeout):
        calls.append(1)
        raise _http_error(429, {"X-RateLimit-Reset": "30"})

    monkeypatch.setattr(reddit.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(reddit.RateLimited) as ei:
        reddit.fetch_page("stocks", after=1, before=None, limit=100, sleep=_nosleep)
    assert ei.value.reset == 30
    assert len(calls) == 1


def test_fetch_page_api_error_body_raises(monkeypatch):
    monkeypatch.setattr(reddit.urllib.request, "urlopen",
                        lambda req, timeout: FakeResp(b'{"data": null, "error": "bad"}'))
    with pytest.raises(reddit.ArchiveError):
        reddit.fetch_page("stocks", after=1, before=None, limit=100, sleep=_nosleep)
