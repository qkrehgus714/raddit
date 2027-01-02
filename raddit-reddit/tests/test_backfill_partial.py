"""backfill.py — 실패 청크가 남은 종목의 잠정 보정(dev 에서 partial 도 보이게)."""
from __future__ import annotations

import sqlite3

import pytest

import backfill as bf
from test_backfill import seed_snaps, ts

DAY = 86400


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "raddit.db"
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE mention_snap (ts INTEGER NOT NULL, ticker TEXT NOT NULL, rank INTEGER NOT NULL, "
                "mentions INTEGER NOT NULL, upvotes INTEGER, mentions_24h_ago INTEGER, rank_24h_ago INTEGER, "
                "PRIMARY KEY (ts, ticker))")
    con.commit(); con.close()
    return bf.Store(str(path))


def _fill(db, ticker, a, b, skip=None):
    """모든 서브레딧·종류의 [a, b) 를 하루 청크로 받은 것으로. skip=(sub, kind, day) 하나는 못 받음."""
    for sub in bf.SUBS:
        for kind in bf.KINDS:
            for d in range(a, b, DAY):
                if skip and (sub, kind, d) == skip:
                    continue
                hours = {h: 1 + (h // 3600) % 7 for h in range(d, d + DAY, 3600)}
                db.replace_hours(ticker, sub, kind, d, d + DAY, hours, mark=True)


def test_coverage_requires_every_sub_and_kind(db):
    a = ts("2026-12-01T00:00:00")
    _fill(db, "AAA", a, a + 3 * DAY, skip=("stocks", "posts", a + DAY))
    cov = bf.coverage(db, "AAA")
    assert cov(a, a + DAY)
    assert not cov(a + 12 * 3600, a + 36 * 3600)     # 못 받은 날에 걸침
    assert cov(a + 2 * DAY, a + 3 * DAY)
    assert not cov(a + 2 * DAY, a + 4 * DAY)          # 받은 범위 밖


def test_partial_calibration_uses_only_fully_fetched_snapshots_and_keeps_status(db):
    hs = ts("2026-12-04T00:00:00")
    _fill(db, "SPY", hs - DAY, hs + 5 * DAY, skip=("stocks", "posts", hs + 2 * DAY))
    hours = db.hourly("SPY", hs - DAY, hs + 5 * DAY)
    snaps = []
    for s in range(hs, hs + 5 * DAY, 3600):
        x = sum(hours.get(s - 3600 * j, 0) for j in range(1, 25))
        snaps.append((s, "SPY", 1, round(x * 0.7)))
    seed_snaps(db, snaps)
    db.ensure_ticker("SPY", "agg", 2, "top")
    db.update("SPY", status="partial", note="실패 청크 1")
    r = bf.calibrate_partial(db, "SPY", hs, hs + 5 * DAY)
    row = db.ticker("SPY")
    assert row["status"] == "partial" and row["note"] == "실패 청크 1"
    assert row["ratio"] == pytest.approx(0.7, abs=0.02) and row["corr"] > 0.95
    # 못 받은 날(hs+2d)에 직전 24시간이 걸친 스냅샷은 뺐다: hs+2d+1h ~ hs+4d-1h 의 47개
    assert r["n"] == 120 - 47


def test_calibrate_only_touches_partial_and_pending_with_chunks(db):
    hs = ts("2026-12-04T00:00:00")
    seed_snaps(db, [(hs + 3600, "ZZZ", 1, 5)])
    for t, st in (("RDY", "ready"), ("PRT", "partial"), ("NEW", "pending")):
        db.ensure_ticker(t, "agg", 1, "top")
        db.update(t, status=st, est_from=hs - 183 * DAY, hist_start=hs, overlap_end=hs + 3 * DAY, ratio=0.5 if st == "ready" else None)
    _fill(db, "PRT", hs - DAY, hs)
    out = bf.calibrate_only(db, now=hs + 5 * DAY)
    assert set(out) == {"PRT"}                 # NEW 는 청크가 없고, RDY 는 이미 보정됨
    assert db.ticker("RDY")["ratio"] == 0.5
