"""backfill.py — Arctic Shift 언급 백필(#199) 단위 검사. 네트워크 없이 가짜 fetch 로 돈다."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

import pytest

import backfill as bf

UTC = timezone.utc


def ts(s: str) -> int:
    return int(datetime.fromisoformat(s).replace(tzinfo=UTC).timestamp())


# ── 시간 처리 ──

def test_label_to_utc_adds_berlin_offset_winter_and_summer():
    # 12-09 실측: 라벨 = 실제 UTC − 1시간(CET). 10-01 실측: − 2시간(CEST)
    assert bf.label_to_utc("2026-12-08T09:00:00.000Z") == ts("2026-12-08T10:00:00")
    assert bf.label_to_utc("2026-10-01T08:00:00.000Z") == ts("2026-10-01T10:00:00")


def test_berlin_dst_boundaries_follow_eu_rule():
    # 2026: 3월 마지막 일요일 03-29 01:00 UTC ~ 10월 마지막 일요일 10-25 01:00 UTC
    assert bf.berlin_offset_h(ts("2026-03-29T00:59:00")) == 1
    assert bf.berlin_offset_h(ts("2026-03-29T01:00:00")) == 2
    assert bf.berlin_offset_h(ts("2026-10-25T00:59:00")) == 2
    assert bf.berlin_offset_h(ts("2026-10-25T01:00:00")) == 1


def test_windows_are_midnight_aligned_and_truncated_at_end():
    w = bf.windows(ts("2026-06-04T00:00:00"), ts("2026-06-09T00:00:00"), days=2)
    assert w == [(ts("2026-06-04T00:00:00"), ts("2026-06-06T00:00:00")),
                 (ts("2026-06-06T00:00:00"), ts("2026-06-08T00:00:00")),
                 (ts("2026-06-08T00:00:00"), ts("2026-06-09T00:00:00"))]
    for a, b in w:
        assert a % 86400 == 0  # 비정시 after 는 200 + 전부 0 을 돌려준다


def test_windows_reject_unaligned_start():
    with pytest.raises(ValueError):
        bf.windows(ts("2026-06-04T05:17:00"), ts("2026-06-09T00:00:00"), days=2)


# ── 원문 카운트 규칙 ──

@pytest.mark.parametrize("text,hit", [
    ("NET earnings beat", True),
    ("bought $NET calls", True),
    ("bought $net calls", True),
    ("net income was up", False),
    ("NETFLIX is not it", False),
    ("the internet", False),
    ("long NET.", True),
])
def test_text_mentions_uppercase_or_dollar_only(text, hit):
    assert bf.text_mentions(text, "NET") is hit


# ── 가짜 아카이브 ──

class FakeArchive:
    """path·params 로 응답을 정한다. 응답 함수가 예외를 던지면 그대로 전파."""

    def __init__(self, handler):
        self.handler = handler
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, path, params):
        self.calls.append((path, dict(params)))
        return self.handler(path, params)


def _iso(t: int) -> str:
    return datetime.fromtimestamp(t, UTC).strftime("%Y-%m-%dT%H:%M:%S")


def agg_reply(counts: dict[int, int]):
    """실제 UTC 시각 → 건수 를 베를린 라벨로 바꿔 돌려주는 집계 응답"""
    def reply(path, params):
        a = int(datetime.fromisoformat(params["after"]).replace(tzinfo=UTC).timestamp())
        b = int(datetime.fromisoformat(params["before"]).replace(tzinfo=UTC).timestamp())
        out = []
        for h in range(a, b, 3600):
            label = h - 3600 * bf.berlin_offset_h(h)
            out.append({"created_utc": _iso(label) + ".000Z", "count": str(counts.get(h, 0))})
        return out
    return reply


def make_client(handler, **kw):
    return bf.Client(fetch=FakeArchive(handler), sleep=lambda s: None, interval=0, **kw)


def test_fetch_agg_returns_true_utc_hours():
    h = ts("2026-12-08T10:00:00")
    c = make_client(agg_reply({h: 3}))
    got = bf.fetch_agg(c, "GME", "stocks", "comments", ts("2026-12-08T00:00:00"), ts("2026-12-09T00:00:00"))
    assert got == {h: 3}
    path, params = c.fetch.calls[0]
    assert path == "comments/search/aggregate"
    assert params["body"] == "GME" and params["frequency"] == "hour"
    assert params["after"].endswith("T00:00:00")


def test_fetch_agg_splits_window_on_repeated_422():
    a, b = ts("2026-12-06T00:00:00"), ts("2026-12-08T00:00:00")
    good = agg_reply({ts("2026-12-06T05:00:00"): 1, ts("2026-12-07T05:00:00"): 2})

    def handler(path, params):
        if params["after"].startswith("2026-12-06") and params["before"].startswith("2026-12-08"):
            raise bf.Timeout422()
        return good(path, params)

    c = make_client(handler)
    got = bf.fetch_agg(c, "GME", "wallstreetbets", "comments", a, b)
    assert sum(got.values()) == 3
    # 2일 창이 실패하면 1일 창 두 개로 나눠 받는다
    assert [p["after"][:10] for _, p in c.fetch.calls[-2:]] == ["2026-12-06", "2026-12-07"]


def test_fetch_agg_rechecks_all_zero_response_once():
    seq = iter([{}, {ts("2026-12-08T03:00:00"): 4}])

    def handler(path, params):
        return agg_reply(next(seq))(path, params)

    c = make_client(handler)
    got = bf.fetch_agg(c, "GME", "wallstreetbets", "comments", ts("2026-12-08T00:00:00"), ts("2026-12-09T00:00:00"))
    assert got == {ts("2026-12-08T03:00:00"): 4}
    assert len(c.fetch.calls) == 2


def test_fetch_agg_raises_when_one_day_window_keeps_failing():
    def handler(path, params):
        raise bf.Timeout422()

    c = make_client(handler)
    with pytest.raises(bf.ChunkFailed):
        bf.fetch_agg(c, "GME", "stocks", "posts", ts("2026-12-08T00:00:00"), ts("2026-12-09T00:00:00"))


def test_client_waits_for_rate_limit_reset_then_retries():
    slept: list[float] = []
    state = {"n": 0}

    def handler(path, params):
        state["n"] += 1
        if state["n"] == 1:
            raise bf.RateLimited(7)
        return []

    c = bf.Client(fetch=FakeArchive(handler), sleep=slept.append, interval=0)
    assert c.get("posts/search", {}) == []
    assert 8 in slept  # reset + 1초


def test_fetch_raw_counts_only_uppercase_or_dollar_and_dedupes_pages():
    a = ts("2026-12-08T00:00:00")
    items = [
        {"id": "a", "created_utc": a + 100, "body": "NET looks good"},
        {"id": "b", "created_utc": a + 200, "body": "net income"},
        {"id": "c", "created_utc": a + 3700, "body": "$net to the moon"},
    ]

    def handler(path, params):
        after = int(params["after"])
        page = [x for x in items if x["created_utc"] >= after][: params["limit"]]
        return page

    c = make_client(handler, raw_page=2)
    got = bf.fetch_raw(c, "NET", "wallstreetbets", "comments", a, a + 86400)
    assert got == {a: 1, a + 3600: 1}


# ── 저장소·계획·보정 ──

@pytest.fixture
def db(tmp_path):
    path = tmp_path / "raddit.db"
    con = sqlite3.connect(path)
    con.executescript("""
    CREATE TABLE mention_snap (ts INTEGER NOT NULL, ticker TEXT NOT NULL, rank INTEGER NOT NULL,
      mentions INTEGER NOT NULL, upvotes INTEGER, mentions_24h_ago INTEGER, rank_24h_ago INTEGER,
      PRIMARY KEY (ts, ticker));
    """)
    con.commit()
    con.close()
    return bf.Store(str(path))


def seed_snaps(store: bf.Store, rows):
    store.con.executemany("INSERT INTO mention_snap (ts, ticker, rank, mentions) VALUES (?,?,?,?)", rows)
    store.con.commit()


def test_select_top_ranks_by_average_mentions_and_skips_noise(db):
    t0 = ts("2026-12-08T00:00:00")
    rows = []
    for k in range(24):
        rows += [(t0 + k * 3600, "AAA", 1, 100), (t0 + k * 3600, "BBB", 2, 50), (t0 + k * 3600, "AG", 3, 80)]
    seed_snaps(db, rows)
    assert bf.select_top(db, 5) == ["AAA", "BBB"]
    assert bf.select_top(db, 1) == ["AAA"]


def test_plan_uses_two_day_windows_for_wsb_comments_only():
    plan = bf.plan(ts("2026-06-04T00:00:00"), ts("2026-07-02T00:00:00"))
    wsb = [p for p in plan if p[0] == "wallstreetbets" and p[1] == "comments"]
    other = [p for p in plan if p[0] == "stocks" and p[1] == "posts"]
    assert all(b - a == 2 * 86400 for _, _, a, b in wsb)
    assert len(other) == 1 and other[0][3] - other[0][2] == 28 * 86400
    assert {p[0] for p in plan} == set(bf.SUBS)


def test_run_ticker_is_resumable_and_idempotent(db):
    t0 = ts("2026-12-01T00:00:00")
    counts = {t0 + 5 * 3600: 2, t0 + 30 * 3600: 1}
    c = make_client(agg_reply(counts))
    db.ensure_ticker("GME", method="agg", rank=1)
    plan = [("stocks", "comments", t0, t0 + 2 * 86400), ("stocks", "posts", t0, t0 + 2 * 86400)]
    assert bf.run_ticker(db, c, "GME", plan) == (2, 0)
    n_calls = len(c.fetch.calls)
    # 다시 돌려도 받은 창은 건너뛰고 행이 늘지 않는다
    assert bf.run_ticker(db, c, "GME", plan) == (0, 0)
    assert len(c.fetch.calls) == n_calls
    assert db.hourly("GME", t0, t0 + 2 * 86400) == {t0 + 5 * 3600: 4, t0 + 30 * 3600: 2}


def test_run_ticker_refetches_window_whose_end_moved(db):
    t0 = ts("2026-12-01T00:00:00")
    c = make_client(agg_reply({t0 + 3600: 1, t0 + 86400 + 3600: 1}))
    db.ensure_ticker("GME", method="agg", rank=1)
    bf.run_ticker(db, c, "GME", [("stocks", "posts", t0, t0 + 86400)])
    # 겹침 구간이 하루 늘면 같은 after 의 창을 더 긴 before 로 다시 받는다(행은 바꿔 쓴다)
    assert bf.run_ticker(db, c, "GME", [("stocks", "posts", t0, t0 + 2 * 86400)]) == (1, 0)
    assert db.hourly("GME", t0, t0 + 2 * 86400) == {t0 + 3600: 1, t0 + 86400 + 3600: 1}


def test_run_ticker_leaves_failed_chunk_for_next_run(db):
    t0 = ts("2026-12-01T00:00:00")

    def handler(path, params):
        raise bf.Timeout422()

    c = make_client(handler)
    db.ensure_ticker("GME", method="agg", rank=1)
    assert bf.run_ticker(db, c, "GME", [("stocks", "posts", t0, t0 + 86400)]) == (0, 1)
    assert db.done_chunks("GME") == {}


def test_run_ticker_retries_failed_chunks_once_after_cooldown(db):
    """시간 초과가 몰린 순간 실패한 청크는 한 바퀴 뒤에 한 번 더 받는다 — 하루를 기다리지 않게."""
    t0 = ts("2026-12-01T00:00:00")
    ok_reply = agg_reply({t0 + 3600: 2})
    calls = {"n": 0}

    def handler(path, params):
        calls["n"] += 1
        # 첫 청크(stocks/posts)는 첫 시도에서 1일 창까지 다 실패(422 x3), 그 뒤로는 성공
        if path.startswith("posts") and calls["n"] <= 3:
            raise bf.Timeout422()
        return ok_reply(path, params)

    slept: list[float] = []
    c = bf.Client(fetch=FakeArchive(handler), sleep=slept.append, interval=0)
    db.ensure_ticker("GME", method="agg", rank=1)
    plan = [("stocks", "posts", t0, t0 + 86400), ("stocks", "comments", t0 + 86400, t0 + 2 * 86400)]
    assert bf.run_ticker(db, c, "GME", plan) == (2, 0)
    assert set(db.done_chunks("GME")) == {("stocks", "posts", t0), ("stocks", "comments", t0 + 86400)}
    assert db.hourly("GME", t0, t0 + 86400) == {t0 + 3600: 2}
    assert bf.RETRY_COOLDOWN in slept


def _overlap(db, ticker, k, scale, noise=0):
    """ApeWisdom 스냅샷 = 보관소 24시간 합 × scale"""
    start = ts("2026-12-04T00:00:00")
    hours = {}
    for h in range(start - 86400, start + 5 * 86400, 3600):
        hours[h] = 1 + (h // 3600) % k
    db.replace_hours(ticker, "stocks", "comments", start - 86400, start + 5 * 86400, hours)
    snaps = []
    for s in range(start, start + 5 * 86400, 3600):
        x = sum(hours.get(s - 3600 * j, 0) for j in range(1, 25))
        snaps.append((s, ticker, 1, round(x * scale) + noise * ((s // 3600 * 7919) % 11)))
    seed_snaps(db, snaps)
    return start


def test_calibrate_marks_ready_with_ratio_and_correlation(db):
    db.ensure_ticker("GME", method="agg", rank=1)
    start = _overlap(db, "GME", 7, 0.7)
    r = bf.calibrate(db, "GME", start, start + 5 * 86400)
    assert r["status"] == "ready"
    assert r["ratio"] == pytest.approx(0.7, abs=0.02)
    assert r["corr"] > 0.95 and r["n"] >= bf.MIN_OVERLAP


def test_calibrate_excludes_low_correlation(db):
    db.ensure_ticker("XYZ", method="raw", rank=1)
    start = _overlap(db, "XYZ", 7, 0.0, noise=20)
    r = bf.calibrate(db, "XYZ", start, start + 5 * 86400)
    assert r["status"] == "excluded"


def test_calibrate_switches_agg_ticker_to_raw_when_ratio_tiny(db):
    db.ensure_ticker("NET", method="agg", rank=1)
    start = _overlap(db, "NET", 7, 0.08)
    r = bf.calibrate(db, "NET", start, start + 5 * 86400)
    assert r["status"] == "pending" and db.ticker("NET")["method"] == "raw"
    assert db.hourly("NET", start - 86400, start + 5 * 86400) == {}
    assert db.done_chunks("NET") == {}


def test_word_tickers_start_on_raw_method():
    assert bf.initial_method("NET") == "raw"
    assert bf.initial_method("ON") == "raw"
    assert bf.initial_method("GME") == "agg"


def test_raw_gives_up_on_ticker_too_common_to_page_through(db):
    a = ts("2026-12-08T00:00:00")

    def handler(path, params):
        after = int(params["after"])
        return [{"id": f"{after}-{k}", "created_utc": after + 1 + k, "body": "IT is"} for k in range(params["limit"])]

    c = make_client(handler, raw_page=10)
    with pytest.raises(bf.TooCommon):
        bf.fetch_raw(c, "IT", "wallstreetbets", "comments", a, a + 86400, max_pages=3)
    db.ensure_ticker("IT", method="raw", rank=1)
    assert bf.run_ticker(db, c, "IT", [("wallstreetbets", "comments", a, a + 86400)]) == (0, 0)
    row = db.ticker("IT")
    assert row["status"] == "excluded" and "흔한" in row["note"]


def test_run_backfills_top_ticker_then_calibrates_and_skips_done_work(db):
    hs = ts("2026-12-04T00:00:00")
    # 아카이브: 매시 2건(모든 서브레딧·종류) → 18조합 × 2 = 시간당 36건, 24시간 864
    def handler(path, params):
        a = int(datetime.fromisoformat(params["after"]).replace(tzinfo=UTC).timestamp())
        b = int(datetime.fromisoformat(params["before"]).replace(tzinfo=UTC).timestamp())
        return agg_reply({h: 2 + (h // 3600) % 5 for h in range(a, b, 3600)})(path, params)

    snaps = []
    for s in range(hs + 2 * 3600, hs + 4 * 86400, 3600):
        x = sum(36 + 18 * ((s // 3600 - j) % 5) for j in range(1, 25))
        snaps += [(s, "AAA", 1, round(x * 0.5)), (s, "BBB", 2, 1)]
    seed_snaps(db, snaps)
    c = make_client(handler)
    out = bf.run(db, c, top=1, now=hs + 4 * 86400 + 3600)
    assert out == {"AAA": "ready"}
    row = db.ticker("AAA")
    assert row["hist_start"] == hs and row["est_from"] == hs - bf.EST_DAYS * 86400
    assert row["overlap_end"] == hs + 4 * 86400
    assert row["ratio"] == pytest.approx(0.5, abs=0.01) and row["corr"] > 0.99
    n = c.requests
    assert bf.run(db, c, top=1, now=hs + 4 * 86400 + 7200) == {"AAA": "ready"}
    assert c.requests == n  # 받은 창은 다시 받지 않는다
    assert db.ticker("BBB") is None


def test_fetch_raw_splits_down_to_hours_when_day_window_times_out():
    a = ts("2026-06-04T00:00:00")
    item = {"id": "x", "created_utc": a + 7 * 3600 + 5, "body": "NET"}

    def handler(path, params):
        if int(params["before"]) - int(params["after"]) > 6 * 3600:
            raise bf.Timeout422()
        return [item] if int(params["after"]) <= item["created_utc"] < int(params["before"]) else []

    c = make_client(handler)
    assert bf.fetch_raw(c, "NET", "wallstreetbets", "comments", a, a + 2 * 86400) == {a + 7 * 3600: 1}
    spans = {int(p["before"]) - int(p["after"]) for _, p in c.fetch.calls}
    assert 6 * 3600 in spans  # 1일 창이 실패하면 6시간 창으로


def test_raw_requests_use_small_pages():
    assert bf.RAW_PAGE <= 25  # 오래된 WSB 댓글은 limit 100 이면 서버 시간 초과(실측), 10~25 는 통과
