"""backfill.py — $5 미만 소형주 풀 (#199 후속)."""
from __future__ import annotations

import sqlite3
from datetime import datetime

import pytest

import backfill as bf
from test_backfill import UTC, agg_reply, make_client, seed_snaps, ts

DAY = 86400


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "raddit.db"
    con = sqlite3.connect(path)
    con.executescript("""
    CREATE TABLE mention_snap (ts INTEGER NOT NULL, ticker TEXT NOT NULL, rank INTEGER NOT NULL,
      mentions INTEGER NOT NULL, upvotes INTEGER, mentions_24h_ago INTEGER, rank_24h_ago INTEGER,
      PRIMARY KEY (ts, ticker));
    CREATE TABLE quote_snap (ts INTEGER NOT NULL, ticker TEXT NOT NULL, price REAL, PRIMARY KEY (ts, ticker));
    CREATE TABLE signal_event (id INTEGER PRIMARY KEY, ticker TEXT NOT NULL);
    """)
    con.commit()
    con.close()
    return bf.Store(str(path))


def seed_quotes(store, prices: dict[str, list[float]], t0: int):
    for t, ps in prices.items():
        for i, p in enumerate(ps):
            store.con.execute("INSERT INTO quote_snap VALUES (?,?,?)", (t0 + i * 3600, t, p))
    store.con.commit()


def test_select_small_uses_last_price_under_5_and_ranks_by_signals_then_mentions(db):
    t0 = ts("2026-12-08T00:00:00")
    seed_snaps(db, [(t0, "BIGC", 1, 500), (t0, "MOBX", 2, 50), (t0, "AMC", 3, 90), (t0, "WAS5", 4, 80),
                    (t0, "NRXP", 5, 10), (t0, "TOP1", 6, 400)])
    # WAS5: 이력 중 $3 이던 때가 있어 소형주(VNDA·UEC 처럼 $5 를 오르내림). BIGC 는 한 번도 $5 미만이 아님
    seed_quotes(db, {"BIGC": [120], "MOBX": [1.6], "AMC": [3.7], "WAS5": [3, 6], "NRXP": [2.1], "TOP1": [1.0]}, t0)
    db.con.executemany("INSERT INTO signal_event (ticker) VALUES (?)", [("NRXP",), ("NRXP",), ("MOBX",)])
    db.con.commit()
    assert bf.select_small(db, 10, exclude=["TOP1"]) == ["NRXP", "MOBX", "AMC", "WAS5"]
    assert bf.select_small(db, 2, exclude=["TOP1"]) == ["NRXP", "MOBX"]
    # 운영자 지정(BYND 처럼 가격 기준 밖)은 맨 앞
    assert bf.select_small(db, 2, exclude=["TOP1"], extra=["bigc"]) == ["BIGC", "NRXP"]


def test_select_small_skips_word_tickers_without_spending_the_cap(db):
    t0 = ts("2026-12-08T00:00:00")
    seed_snaps(db, [(t0, "HERE", 1, 900), (t0, "OPEN", 2, 800), (t0, "UP", 3, 700), (t0, "MOBX", 4, 5)])
    seed_quotes(db, {"HERE": [1.0], "OPEN": [1.0], "UP": [1.0], "MOBX": [1.6]}, t0)
    assert bf.select_small(db, 1) == ["MOBX"]


def test_select_small_without_quote_table_is_empty(tmp_path):
    path = tmp_path / "r.db"
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE mention_snap (ts INTEGER, ticker TEXT, rank INTEGER, mentions INTEGER)")
    con.commit(); con.close()
    assert bf.select_small(bf.Store(str(path)), 10) == []


def test_word_like_small_caps():
    for t in ("IT", "YOU", "AM", "ON", "ALL", "OPEN", "CAN", "LINK", "HERE", "UP", "IQ"):
        assert bf.word_like(t), t
    for t in ("MOBX", "AMC", "NRXP", "BYND", "VNDA", "UEC", "LAES"):
        assert not bf.word_like(t), t


def test_queue_puts_resumes_then_small_caps_then_top_then_ready_then_raw():
    rows = [
        {"ticker": "MU", "status": "partial", "method": "raw", "rank": 5, "pool": "top", "_chunks": 6},
        {"ticker": "NVDA", "status": "ready", "method": "agg", "rank": 1, "pool": "top", "_chunks": 214},
        {"ticker": "SPY", "status": "partial", "method": "agg", "rank": 2, "pool": "top", "_chunks": 213},
        {"ticker": "META", "status": "pending", "method": "agg", "rank": 21, "pool": "top", "_chunks": 0},
        {"ticker": "MOBX", "status": "pending", "method": "agg", "rank": 101, "pool": "small", "_chunks": 0},
        {"ticker": "AMC", "status": "pending", "method": "agg", "rank": 100, "pool": "small", "_chunks": 0},
        {"ticker": "AM", "status": "pending", "method": "raw", "rank": 18, "pool": "top", "_chunks": 0},
    ]
    assert bf.queue_order(rows) == ["SPY", "AMC", "MOBX", "META", "NVDA", "MU", "AM"]


def test_pool_top_wins_and_small_never_downgrades_top(db):
    db.ensure_ticker("AMC", "agg", 100, "small")
    assert db.ticker("AMC")["pool"] == "small"
    db.ensure_ticker("AMC", "agg", 3, "top")
    assert db.ticker("AMC")["pool"] == "top"
    db.ensure_ticker("AMC", "agg", 100, "small")
    assert db.ticker("AMC")["pool"] == "top"
    db.ensure_ticker("AMC", "agg", None, None)  # --tickers 수동 실행은 풀을 바꾸지 않는다
    assert db.ticker("AMC")["pool"] == "top"


def _overlap(db, ticker, k, scale):
    start = ts("2026-12-04T00:00:00")
    hours = {h: 1 + (h // 3600) % k for h in range(start - DAY, start + 5 * DAY, 3600)}
    db.replace_hours(ticker, "stocks", "comments", start - DAY, start + 5 * DAY, hours)
    snaps = []
    for s in range(start, start + 5 * DAY, 3600):
        x = sum(hours.get(s - 3600 * j, 0) for j in range(1, 25))
        snaps.append((s, ticker, 1, round(x * scale)))
    seed_snaps(db, snaps)
    return start


def test_small_cap_with_tiny_ratio_is_excluded_not_switched_to_raw(db):
    db.ensure_ticker("LOTS", "agg", 100, "small")
    start = _overlap(db, "LOTS", 7, 0.08)
    r = bf.calibrate(db, "LOTS", start, start + 5 * DAY)
    row = db.ticker("LOTS")
    assert r["status"] == "excluded" and row["method"] == "agg"
    assert row["note"].startswith(bf.WORD_SKIP_NOTE)
    assert bf._skipped(row)


def test_run_adds_small_caps_skips_word_tickers_and_fetches_small_first(db):
    hs = ts("2026-12-04T00:00:00")

    def handler(path, params):
        a = int(datetime.fromisoformat(params["after"]).replace(tzinfo=UTC).timestamp())
        b = int(datetime.fromisoformat(params["before"]).replace(tzinfo=UTC).timestamp())
        return agg_reply({h: 1 + (h // 3600) % 5 for h in range(a, b, 3600)})(path, params)

    snaps = []
    for s in range(hs + 2 * 3600, hs + 4 * DAY, 3600):
        x = sum(18 * (1 + (s // 3600 - j) % 5) for j in range(1, 25))
        snaps += [(s, "TOPX", 1, 900), (s, "MOBX", 2, round(x * 0.5)), (s, "HERE", 3, 30)]
    seed_snaps(db, snaps)
    seed_quotes(db, {"TOPX": [150.0], "MOBX": [1.6], "HERE": [1.6]}, hs)
    c = make_client(handler)
    out = bf.run(db, c, top=1, now=hs + 4 * DAY + 3600, small=5)
    assert out["MOBX"] == "ready" and "HERE" not in out
    assert db.ticker("MOBX")["pool"] == "small" and db.ticker("TOPX")["pool"] == "top"
    assert db.ticker("HERE") is None  # 단어형 소형주는 등록도·요청도 하지 않는다
    first = c.fetch.calls[0][1]
    assert first.get("body", first.get("query")) == "MOBX"  # 소형주가 상위 종목보다 먼저


def test_zero_recheck_wait_is_short():
    assert bf.ZERO_RECHECK_WAIT <= 2
