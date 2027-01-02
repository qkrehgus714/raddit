"""backfill.py — PR #200 리뷰에서 나온 경계 사례 (#199)."""
from __future__ import annotations

import io
import sqlite3
import urllib.error
from datetime import datetime

import pytest

import backfill as bf
from test_backfill import UTC, FakeArchive, agg_reply, make_client, seed_snaps, ts

DAY = 86400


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


# ── 버킷 라벨: 서머타임 전환 ──

def test_label_to_utc_uses_offset_of_the_real_hour_at_autumn_switch():
    # 10-25 01:00 UTC 부터 CET(+1). 실제 01:00 → 라벨 00:00. 라벨 시각의 오프셋(+2)을 쓰면 02:00 으로 밀린다
    assert bf.label_to_utc("2026-10-25T00:00:00.000Z") == ts("2026-10-25T01:00:00")
    # 전환 직전: 실제 00:00(CEST) → 라벨 전날 22:00
    assert bf.label_to_utc("2026-10-24T22:00:00.000Z") == ts("2026-10-25T00:00:00")
    # 평소는 그대로
    assert bf.label_to_utc("2026-12-08T09:00:00.000Z") == ts("2026-12-08T10:00:00")
    assert bf.label_to_utc("2026-07-01T08:00:00.000Z") == ts("2026-07-01T10:00:00")


def test_label_to_utc_round_trips_every_hour_through_both_switches():
    for start in (ts("2026-03-28T00:00:00"), ts("2026-10-24T00:00:00")):
        for h in range(start, start + 2 * DAY, 3600):
            label = h - 3600 * bf.berlin_offset_h(h)
            got = bf.label_to_utc(datetime.fromtimestamp(label, UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z"))
            # 봄 전환(03-29 00:00·01:00 UTC 가 같은 라벨)만 이른 쪽으로 모인다
            assert got in (h, h - 3600), (h, got)
            if not (ts("2026-03-29T00:00:00") <= h <= ts("2026-03-29T01:00:00")):
                assert got == h


# ── 응답 형식·HTTP 오류 ──

def test_fetch_agg_rejects_rows_without_numeric_count():
    a = ts("2026-12-08T00:00:00")
    for rows in ([{}], [{"created_utc": "2026-12-08T09:00:00.000Z", "count": "many"}], [{"count": 3}]):
        c = make_client(lambda p, q, rows=rows: rows)
        with pytest.raises(bf.ChunkFailed):
            bf.fetch_agg(c, "GME", "stocks", "posts", a, a + DAY)


def test_fetch_agg_still_accepts_explicit_zero_counts():
    a = ts("2026-12-08T00:00:00")
    c = make_client(agg_reply({}))
    assert bf.fetch_agg(c, "GME", "stocks", "posts", a, a + DAY) == {}


def _http_error(code: int, headers: dict):
    msg = urllib.error.HTTPError("u", code, "x", hdrs=None, fp=io.BytesIO(b"{}"))
    msg.headers = headers
    return msg


@pytest.mark.parametrize("reset, want", [("12", 12.0), ("unknown", 30.0), ("-5", 30.0), ("inf", 30.0), (None, 30.0)])
def test_http_fetch_429_with_bad_reset_header_falls_back_to_default(monkeypatch, reset, want):
    def boom(req, timeout):
        raise _http_error(429, {} if reset is None else {"x-ratelimit-reset": reset})
    monkeypatch.setattr(bf.urllib.request, "urlopen", boom)
    with pytest.raises(bf.RateLimited) as e:
        bf.http_fetch("posts/search", {})
    assert e.value.reset == want


def test_client_backs_off_exponentially_on_422():
    slept: list[float] = []

    def handler(path, params):
        raise bf.Timeout422()

    c = bf.Client(fetch=FakeArchive(handler), sleep=slept.append, interval=0, tries_422=4)
    with pytest.raises(bf.Timeout422):
        c.get("x", {})
    assert slept == [5, 10, 20]


# ── 원문 커서 ──

def test_fetch_raw_fails_chunk_when_cursor_cannot_advance():
    """같은 초에 한 페이지 넘게 있으면 created_utc 커서로는 더 못 간다 — 완료로 기록하지 않는다."""
    a = ts("2026-12-08T00:00:00")

    def handler(path, params):
        return [{"id": f"x{k}", "created_utc": a + 10, "body": "NET"} for k in range(params["limit"])]

    c = make_client(handler, raw_page=5)
    with pytest.raises(bf.ChunkFailed):
        bf.fetch_raw(c, "NET", "stocks", "comments", a, a + DAY)


def test_fetch_raw_default_client_sends_small_limit():
    a = ts("2026-12-08T00:00:00")
    c = bf.Client(fetch=FakeArchive(lambda p, q: []), sleep=lambda s: None, interval=0)
    bf.fetch_raw(c, "NET", "wallstreetbets", "comments", a, a + DAY)
    assert c.fetch.calls and all(int(q["limit"]) <= 25 for _, q in c.fetch.calls)


# ── 수동 실행이 순위를 지우지 않는다 ──

def test_manual_tickers_keep_existing_rank(db):
    db.ensure_ticker("GME", method="agg", rank=1)
    db.ensure_ticker("GME", method="agg", rank=None)
    assert db.ticker("GME")["rank"] == 1
    db.ensure_ticker("NEW", method="agg", rank=None)
    assert db.ticker("NEW")["rank"] is None


# ── 늦게 상위에 든 종목의 보정 구간 ──

def test_ticker_entering_top_after_overlap_period_calibrates_on_its_own_window(db):
    hs = ts("2026-12-04T00:00:00")
    late = hs + 40 * DAY          # CCC 가 처음 목록에 든 날
    now = late + 10 * DAY + 3600

    def handler(path, params):
        a = int(datetime.fromisoformat(params["after"]).replace(tzinfo=UTC).timestamp())
        b = int(datetime.fromisoformat(params["before"]).replace(tzinfo=UTC).timestamp())
        return agg_reply({h: 2 + (h // 3600) % 5 for h in range(a, b, 3600)})(path, params)

    snaps = [(hs, "AAA", 1, 1)]   # 이력 시작 = 12-04
    for s in range(late, late + 10 * DAY, 3600):
        x = sum(36 + 18 * ((s // 3600 - j) % 5) for j in range(1, 25))
        snaps.append((s, "CCC", 1, round(x * 0.5)))
    seed_snaps(db, snaps)
    c = make_client(handler)
    assert bf.run(db, c, top=1, now=now) == {"CCC": "ready"}
    row = db.ticker("CCC")
    assert row["hist_start"] == hs and row["cal_from"] == late and row["overlap_end"] == late + 10 * DAY
    assert row["ratio"] == pytest.approx(0.5, abs=0.01)
    # 12-04 ~ 진입 전날 사이 40일은 받지 않는다
    for _, q in c.fetch.calls:
        a = int(datetime.fromisoformat(q["after"]).replace(tzinfo=UTC).timestamp())
        assert not (hs <= a < late), q


def test_early_ticker_keeps_contiguous_window(db):
    hs = ts("2026-12-04T00:00:00")
    seed_snaps(db, [(hs + 3600, "AAA", 1, 5)])
    c = make_client(agg_reply({}))
    bf.run(db, c, top=1, now=hs + 3 * DAY)
    row = db.ticker("AAA")
    assert row["cal_from"] == hs and row["overlap_end"] == hs + 3 * DAY


# ── 잠금 ──

def test_lock_skips_only_on_real_contention(tmp_path, monkeypatch):
    fcntl = pytest.importorskip("fcntl")
    path = str(tmp_path / "raddit.db")
    first = bf._lock(path)
    with pytest.raises(SystemExit) as e:
        bf._lock(path)
    assert e.value.code == 0
    first.close()

    def broken(f, op):
        raise OSError(5, "I/O error")
    monkeypatch.setattr(fcntl, "flock", broken)
    with pytest.raises(OSError):
        bf._lock(path)
