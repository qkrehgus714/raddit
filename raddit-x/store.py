"""X 언급 로컬 저장소 (SQLite). 이 PC 전용, 저장소 밖 경로에 둔다."""
from __future__ import annotations

import json
import os
import sqlite3
import time
from contextlib import contextmanager
from typing import Iterable, Iterator, Optional

DEFAULT_RETENTION_DAYS = 30

_SCHEMA = """
CREATE TABLE IF NOT EXISTS tweets (
    id          TEXT PRIMARY KEY,
    created_at  INTEGER NOT NULL,
    handle      TEXT NOT NULL,
    text        TEXT NOT NULL,
    cashtags    TEXT NOT NULL,          -- JSON 배열
    likes       INTEGER,                -- 안 보였으면 NULL
    reposts     INTEGER,
    first_seen  INTEGER NOT NULL,
    last_seen   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tweets_created ON tweets(created_at);
-- 어떤 검색어($TICKER)에서 봤는지. 한 글이 여러 검색에 걸릴 수 있다.
CREATE TABLE IF NOT EXISTS tweet_queries (
    tweet_id    TEXT NOT NULL REFERENCES tweets(id) ON DELETE CASCADE,
    ticker      TEXT NOT NULL,
    seen_at     INTEGER NOT NULL,
    PRIMARY KEY (tweet_id, ticker)
);
CREATE INDEX IF NOT EXISTS tq_ticker ON tweet_queries(ticker, seen_at);
-- 멈춤·오류·라운드 기록
CREATE TABLE IF NOT EXISTS events (
    ts      INTEGER NOT NULL,
    kind    TEXT NOT NULL,
    ticker  TEXT,
    detail  TEXT
);
"""


class Store:
    def __init__(self, path: str):
        self.path = path

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        """커밋(예외 시 롤백) 후 반드시 닫는다(Windows 파일 잠금 방지)."""
        conn = sqlite3.connect(self.path, timeout=5)
        try:
            conn.execute("PRAGMA foreign_keys=ON")
            with conn:
                yield conn
        finally:
            conn.close()

    def init(self) -> None:
        os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
        with self._conn() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(_SCHEMA)

    def upsert(self, tweets: Iterable[dict], ticker: str, now: Optional[int] = None) -> int:
        """저장하고 '새로 본 글' 수를 돌려준다. 이미 있던 글은 카운트·last_seen 만 갱신."""
        now = int(now if now is not None else time.time())
        new = 0
        with self._conn() as conn:
            for t in tweets:
                cur = conn.execute(
                    "INSERT INTO tweets(id, created_at, handle, text, cashtags, likes, reposts, first_seen, last_seen) "
                    "VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
                    (t["id"], int(t["created_at"]), t["handle"], t["text"], json.dumps(t["cashtags"]),
                     t["likes"], t["reposts"], now, now),
                )
                if cur.rowcount:
                    new += 1
                else:
                    conn.execute(
                        "UPDATE tweets SET likes=COALESCE(?, likes), reposts=COALESCE(?, reposts), "
                        "text=?, cashtags=?, last_seen=? WHERE id=?",
                        (t["likes"], t["reposts"], t["text"], json.dumps(t["cashtags"]), now, t["id"]),
                    )
                conn.execute(
                    "INSERT INTO tweet_queries(tweet_id, ticker, seen_at) VALUES (?,?,?) "
                    "ON CONFLICT(tweet_id, ticker) DO UPDATE SET seen_at=excluded.seen_at",
                    (t["id"], ticker.upper(), now),
                )
        return new

    def purge(self, retention_days: int = DEFAULT_RETENTION_DAYS, now: Optional[int] = None) -> int:
        cutoff = int(now if now is not None else time.time()) - retention_days * 86400
        with self._conn() as conn:
            n = conn.execute("DELETE FROM tweets WHERE created_at < ?", (cutoff,)).rowcount
            conn.execute("DELETE FROM events WHERE ts < ?", (cutoff,))
        return n

    def log_event(self, kind: str, ticker: Optional[str] = None, detail: Optional[str] = None,
                  now: Optional[int] = None) -> None:
        with self._conn() as conn:
            conn.execute("INSERT INTO events(ts, kind, ticker, detail) VALUES (?,?,?,?)",
                         (int(now if now is not None else time.time()), kind, ticker, detail))

    def get(self, tweet_id: str) -> Optional[dict]:
        with self._conn() as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute("SELECT * FROM tweets WHERE id=?", (tweet_id,)).fetchone()
            if not row:
                return None
            d = dict(row)
            d["cashtags"] = json.loads(d["cashtags"])
            d["queries"] = [r[0] for r in conn.execute(
                "SELECT ticker FROM tweet_queries WHERE tweet_id=? ORDER BY ticker", (tweet_id,))]
            return d

    def count(self) -> int:
        with self._conn() as conn:
            return conn.execute("SELECT COUNT(*) FROM tweets").fetchone()[0]

    def events(self, since: int = 0) -> list[dict]:
        with self._conn() as conn:
            conn.row_factory = sqlite3.Row
            return [dict(r) for r in conn.execute(
                "SELECT * FROM events WHERE ts >= ? ORDER BY ts", (since,))]
