"""레딧 게시물 로컬 저장소 (SQLite).

수집 스레드가 쓰고 RPC 가 읽는다. 연결은 호출마다 새로 열고(WAL), 쓰기는 락으로 직렬화한다.
"""
from __future__ import annotations

import os
import re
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
-- RPC 로 조회된 티커(최근 요청 시각). 수집기가 종목 전용 서브레딧을 찾는 대상.
-- processed_at: 수집기가 마지막으로 처리한 시각. 주기당 상한이 있어도 오래 밀린 티커부터 돌린다.
CREATE TABLE IF NOT EXISTS wanted (ticker TEXT PRIMARY KEY, requested_at INTEGER NOT NULL,
                                   processed_at INTEGER);
-- 티커 ↔ 종목 전용 서브레딧 탐색 결과. status: 'ok'(연결) / 'none'(없음·무관)
CREATE TABLE IF NOT EXISTS ticker_subs (
    ticker     TEXT NOT NULL,
    candidate  TEXT NOT NULL,
    subreddit  TEXT NOT NULL,
    status     TEXT NOT NULL,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY (ticker, candidate)
);
"""

# 지금까지 받은 가장 최근 글의 작성 시각. 글이 보존 기간을 넘겨 지워져도 남는다 — 원천이 멈춘 것은
# 이 값으로 판단한다(수집 '성공'은 빈 응답에도 기록돼 2026-12-18~22 에 멈춤을 가렸다).
_LATEST_POST = "latest_post"
_RAISE_LATEST = (
    "INSERT INTO meta(key, value) SELECT ?, MAX(created_utc) FROM posts WHERE created_utc <= ? "
    "HAVING MAX(created_utc) IS NOT NULL ON CONFLICT(key) DO UPDATE SET value=excluded.value "
    "WHERE CAST(excluded.value AS INTEGER) > CAST(meta.value AS INTEGER)"
)

# RPC 가 받는 종목 기호 범위 — BRK.B·BF-B 같은 점·하이픈 기호도 기록한다
_TICKER_OK = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")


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
            conn.execute(_RAISE_LATEST, (_LATEST_POST, int(time.time())))  # 이 값이 없던 기존 DB 채우기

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
            conn.execute(_RAISE_LATEST, (_LATEST_POST, int(fetched_at)))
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

    def latest_post(self) -> Optional[int]:
        """지금까지 받은 가장 최근 글의 작성 시각(글이 지워져도 유지)."""
        v = self.get_meta(_LATEST_POST)
        return int(v) if v else None

    def count(self) -> int:
        with self._conn() as conn:
            return conn.execute("SELECT COUNT(*) FROM posts").fetchone()[0]

    def query(self, ticker: str, limit: int = 15, now: Optional[int] = None,
              retention_days: int = DEFAULT_RETENTION_DAYS) -> list[dict]:
        """티커 관련 최근 글, 최신순 — RPC 응답 형식 {title,url,subreddit,ts}.

        두 가지를 합친다: (1) 제목에 티커가 나오는 글 — SQL LIKE(대소문자 무시)로 후보를
        좁히고 대소문자·단어경계 정규식으로 확정, (2) 그 티커에 연결된 종목 전용
        서브레딧(r/IonQ 등)의 글 — 제목에 티커가 없어도 그 종목 글이다.
        """
        ticker = (ticker or "").strip().upper()
        if not ticker:
            return []
        cutoff = int(now if now is not None else time.time()) - retention_days * 86400
        subs = [x.lower() for x in self.linked_subs(ticker)]
        like = "%" + ticker.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        sub_clause = f" OR lower(subreddit) IN ({','.join('?' * len(subs))})" if subs else ""
        with self._conn() as conn:
            cur = conn.execute(
                "SELECT title, url, subreddit, created_utc FROM posts "
                f"WHERE created_utc >= ? AND (title LIKE ? ESCAPE '\\'{sub_clause}) "
                "ORDER BY created_utc DESC",
                (cutoff, like, *subs),
            )
            out: list[dict] = []
            for title, url, sub, ts in cur:
                if sub.lower() in subs or _title_has_ticker(title, ticker):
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

    # --- 종목 전용 서브레딧 -------------------------------------------------

    def want(self, ticker: str, now: Optional[int] = None) -> None:
        """RPC 로 조회된 티커를 기록한다(형식이 티커가 아니면 무시)."""
        t = (ticker or "").strip().upper()
        if not _TICKER_OK.match(t):
            return
        ts = int(now if now is not None else time.time())
        with self._wlock, self._conn() as conn:
            conn.execute("INSERT INTO wanted(ticker, requested_at) VALUES (?, ?) "
                         "ON CONFLICT(ticker) DO UPDATE SET requested_at=excluded.requested_at",
                         (t, ts))

    def wanted(self, since: int, limit: int) -> list[str]:
        """since 이후 요청된 티커 중 처리한 지 가장 오래된 것부터(한 번도 안 한 것 먼저, 그 안에서는 먼저 요청된 순).

        주기당 상한(limit)이 있어도 순환하므로, 최근 요청이 많이 몰려도 앞선 티커가 굶지 않는다.
        """
        with self._conn() as conn:
            rows = conn.execute("SELECT ticker FROM wanted WHERE requested_at >= ? "
                                "ORDER BY processed_at IS NOT NULL, processed_at, "
                                "requested_at, ticker LIMIT ?",
                                (int(since), int(limit))).fetchall()
        return [r[0] for r in rows]

    def mark_processed(self, tickers: Iterable[str], now: int) -> None:
        rows = [(int(now), t) for t in tickers]
        if not rows:
            return
        with self._wlock, self._conn() as conn:
            conn.executemany("UPDATE wanted SET processed_at = ? WHERE ticker = ?", rows)

    def sub_status(self, ticker: str, candidate: str) -> Optional[tuple[str, str, int]]:
        """(status, subreddit, checked_at) 또는 None(아직 안 찾아봄)."""
        with self._conn() as conn:
            row = conn.execute("SELECT status, subreddit, checked_at FROM ticker_subs "
                               "WHERE ticker = ? AND candidate = ?",
                               (ticker, candidate.lower())).fetchone()
        return (row[0], row[1], int(row[2])) if row else None

    def set_sub_status(self, ticker: str, candidate: str, subreddit: str, status: str,
                       checked_at: int) -> None:
        with self._wlock, self._conn() as conn:
            conn.execute("INSERT INTO ticker_subs(ticker, candidate, subreddit, status, checked_at) "
                         "VALUES (?,?,?,?,?) ON CONFLICT(ticker, candidate) DO UPDATE SET "
                         "subreddit=excluded.subreddit, status=excluded.status, "
                         "checked_at=excluded.checked_at",
                         (ticker, candidate.lower(), subreddit, status, int(checked_at)))

    def linked_subs(self, ticker: str) -> list[str]:
        """티커에 연결된(status='ok') 종목 전용 서브레딧 이름."""
        with self._conn() as conn:
            rows = conn.execute("SELECT DISTINCT subreddit FROM ticker_subs "
                                "WHERE ticker = ? AND status = 'ok' ORDER BY subreddit",
                                (ticker,)).fetchall()
        return [r[0] for r in rows]
