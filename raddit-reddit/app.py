"""
raddit-reddit — 레딧 게시물 RPC 마이크로서비스.

레딧 직접 접근이 막혀(2026-11~), 공개 아카이브 Arctic Shift 에서 6개 서브레딧의
최신 글을 주기적으로 받아 SQLite 에 쌓고(collector.py), RPC 는 DB 조회만 한다.
최근 7일 안에 조회된 티커는 이름이 같은 종목 전용 서브레딧(r/IonQ·r/GME 등)도 찾아 수집한다.
외부 호출이 RPC 경로에 없으므로 응답은 수 ms 이고, 수집이 실패해도 마지막 데이터를 준다.

엔드포인트
  GET /rpc/reddit-posts?ticker=GME&limit=15  → {"ticker","posts":[{title,url,subreddit,ts}],"latest_post_ts"}
  GET /healthz                               → {"status":"ok", 수집 상태...}

환경변수
  REDDIT_DB_PATH        SQLite 경로 (기본: RADDIT_DB_PATH 와 같은 디렉터리의 reddit.db,
                        그것도 없으면 ./reddit.db)
  REDDIT_COLLECT        1/true 면 수집 스레드 실행 (같은 서버의 환경 중 하나만 켠다)
  REDDIT_COLLECT_PERIOD 수집 주기(초, 기본 600)
  REDDIT_RETENTION_DAYS 보존 기간(일, 기본 30)
  RPC_KEY               설정 시 X-RPC-Key 헤더 일치 필요
"""
from __future__ import annotations

import hmac
import logging
import os
import sqlite3
import threading
import time
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, Header, HTTPException, Query

import collector
from store import Store

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("raddit-reddit")


def _db_path() -> str:
    explicit = os.environ.get("REDDIT_DB_PATH", "").strip()
    if explicit:
        return explicit
    web_db = os.environ.get("RADDIT_DB_PATH", "").strip()
    if web_db:
        return os.path.join(os.path.dirname(web_db), "reddit.db")
    return "reddit.db"


def _flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


_RPC_KEY = os.environ.get("RPC_KEY", "").strip()
COLLECT = _flag("REDDIT_COLLECT")
PERIOD = max(60, int(os.environ.get("REDDIT_COLLECT_PERIOD", "600") or 600))
RETENTION_DAYS = max(1, int(os.environ.get("REDDIT_RETENTION_DAYS", "30") or 30))
STORE = Store(_db_path())
COLLECTOR_THREAD: Optional[threading.Thread] = None


def _collect(store: Store, subreddits) -> dict:
    return collector.collect_once(store, subreddits, retention_days=RETENTION_DAYS)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global COLLECTOR_THREAD
    STORE.init()
    if COLLECT:
        COLLECTOR_THREAD = threading.Thread(
            target=collector.run_forever,
            kwargs={"store": STORE, "period": PERIOD, "collect": _collect},
            name="arctic-shift-collector",
            daemon=True,
        )
        COLLECTOR_THREAD.start()
        log.info("수집 시작: db=%s, 주기 %ds, 보존 %d일", STORE.path, PERIOD, RETENTION_DAYS)
    else:
        log.info("수집 꺼짐(REDDIT_COLLECT): db=%s 읽기만", STORE.path)
    yield


app = FastAPI(
    title="raddit-reddit",
    description="레딧 게시물 RPC (Arctic Shift 수집 + SQLite)",
    version="0.2.0",
    lifespan=lifespan,
)


def _check_key(x_rpc_key: Optional[str]) -> None:
    """RPC_KEY 가 설정된 경우 헤더 일치 검사 (constant-time). 미설정 시 인증 생략(개발/내부망)."""
    if _RPC_KEY:
        if not hmac.compare_digest((x_rpc_key or "").encode("utf-8"), _RPC_KEY.encode("utf-8")):
            raise HTTPException(status_code=401, detail="invalid RPC key")


def _age(key: str) -> Optional[int]:
    v = STORE.get_meta(key)
    return int(time.time()) - int(v) if v else None


@app.get("/healthz")
def healthz() -> dict:
    return {
        "status": "ok",
        "collect": COLLECT,
        "posts": STORE.count(),
        "latest_post_ts": STORE.latest_post(),
        "last_success_age_s": _age("last_success"),
        "last_attempt_age_s": _age("last_attempt"),
    }


@app.get("/rpc/reddit-posts")
def reddit_posts(
    ticker: str = Query(..., min_length=1, max_length=16),
    limit: int = Query(15, ge=1, le=50),
    x_rpc_key: Optional[str] = Header(None, alias="X-RPC-Key"),
) -> dict:
    _check_key(x_rpc_key)
    t = ticker.strip().upper()
    try:
        STORE.want(t)  # 수집기가 이 종목의 전용 서브레딧(r/IonQ 등)을 찾아 함께 수집한다
    except sqlite3.Error:  # 기록 실패(디스크 부족 등)가 기존 게시물 조회를 막지 않게
        log.warning("티커 기록 실패: %s", t, exc_info=True)
    return {"ticker": t, "posts": STORE.query(t, limit=limit, retention_days=RETENTION_DAYS),
            "latest_post_ts": STORE.latest_post()}
