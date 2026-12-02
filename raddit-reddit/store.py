"""레딧 게시물 로컬 저장소 (SQLite).

수집 스레드가 쓰고 RPC 가 읽는다. 연결은 호출마다 새로 열고(WAL), 쓰기는 락으로 직렬화한다.
"""
from __future__ import annotations

import os
import sqlite3
import threading
import time
from typing import Iterable, Optional

from reddit import _title_has_ticker

DEFAULT_RETENTION_DAYS = 30

_SCHEMA = """
CREATE TABLE IF NOT EXISTS posts (
    id          TEXT PRIMARY KEY,
    subreddit   TEXT NOT NULL,
    title       TEXT NOT NULL,
    url         TEXT NOT NULL,
    created_utc INTEGER NOT NULL,
    fetched_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_created ON posts(created_utc);
CREATE INDEX IF NOT EXISTS posts_sub_created ON posts(subreddit, created_utc);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""


class Store:
    def __init__(self, path: str):
        self.path = path
        self._wlock = threading.Lock()

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=5)
        conn.execute("PRAGMA busy_timeout=5000")
        return conn

    def init(self) -> None:
        parent = os.path.dirname(os.path.abspath(self.path))
        os.makedirs(parent, exist_ok=True)
        with self._wlock, self._conn() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(_SCHEMA)

    def upsert(self, posts: Iterable[dict], fetched_at: int) -> int:
        rows = [(p["id"], p["subreddit"], p["title"], p["url"], int(p["created_utc"]), int(fetched_at))
                for p in posts]
        if not rows:
            return 0
        with self._wlock, self._conn() as conn:
            conn.executemany(
                "INSERT INTO posts(id, subreddit, title, url, created_utc, fetched_at) "
                "VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
                "subreddit=excluded.subreddit, title=excluded.title, url=excluded.url, "
                "created_utc=excluded.created_utc, fetched_at=excluded.fetched_at",
                rows,
            )
        return len(rows)

    def delete_ids(self, ids: Iterable[str]) -> int:
        ids = [(i,) for i in ids]
        if not ids:
            return 0
        with self._wlock, self._conn() as conn:
            cur = conn.executemany("DELETE FROM posts WHERE id = ?", ids)
            return cur.rowcount

    def purge(self, retention_days: int = DEFAULT_RETENTION_DAYS, now: Optional[int] = None) -> int:
        cutoff = int(now if now is not None else time.time()) - retention_days * 86400
        with self._wlock, self._conn() as conn:
            return conn.execute("DELETE FROM posts WHERE created_utc < ?", (cutoff,)).rowcount

    def latest_created(self, subreddit: str) -> Optional[int]:
        with self._conn() as conn:
            row = conn.execute("SELECT MAX(created_utc) FROM posts WHERE subreddit = ?",
                               (subreddit,)).fetchone()
        return row[0] if row and row[0] is not None else None

    def count(self) -> int:
        with self._conn() as conn:
            return conn.execute("SELECT COUNT(*) FROM posts").fetchone()[0]

    def query(self, ticker: str, limit: int = 15, now: Optional[int] = None,
              retention_days: int = DEFAULT_RETENTION_DAYS) -> list[dict]:
        """티커가 제목에 나오는 최근 글, 최신순 — RPC 응답 형식 {title,url,subreddit,ts}.

        SQL LIKE(대소문자 무시)로 후보를 좁히고, 대소문자·단어경계 정규식으로 확정한다.
        """
        ticker = (ticker or "").strip().upper()
        if not ticker:
            return []
        cutoff = int(now if now is not None else time.time()) - retention_days * 86400
        like = "%" + ticker.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        with self._conn() as conn:
            cur = conn.execute(
                "SELECT title, url, subreddit, created_utc FROM posts "
                "WHERE created_utc >= ? AND title LIKE ? ESCAPE '\\' "
                "ORDER BY created_utc DESC",
                (cutoff, like),
            )
            out: list[dict] = []
            for title, url, sub, ts in cur:
                if _title_has_ticker(title, ticker):
                    out.append({"title": title, "url": url, "subreddit": sub, "ts": ts})
                    if len(out) >= limit:
                        break
        return out

    def get_meta(self, key: str) -> Optional[str]:
        with self._conn() as conn:
            row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        return row[0] if row else None

    def set_meta(self, key: str, value: str) -> None:
        with self._wlock, self._conn() as conn:
            conn.execute("INSERT INTO meta(key, value) VALUES (?, ?) "
                         "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))
