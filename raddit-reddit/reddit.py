"""
레딧 게시물 — Arctic Shift 아카이브 클라이언트와 파싱·티커 매칭.

레딧은 2026-11 이후 비로그인 RSS/JSON 접근을 막았다(서버·가정용 IP 모두 404/429).
그래서 공개 아카이브 Arctic Shift(arctic-shift.photon-reddit.com)에서 서브레딧별
최신 글 목록을 받아 로컬 DB에 쌓고, 티커 조회는 DB에서만 한다(collector.py, store.py).

★ 키워드 검색(title=/query=)은 쓰지 않는다. 활발한 서브레딧에서는 대부분 422로
거절된다(실측 성공률 22%). "최신 글 목록 + 로컬 필터"만 안정적이다.
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable, Optional

ARCHIVE_URL = "https://arctic-shift.photon-reddit.com/api/posts/search"
SUBREDDITS = (
    "pennystocks",
    "wallstreetbets",
    "stocks",
    "investing",
    "Shortsqueeze",
    "smallstreetbets",
)
# 무료 서비스 예의: 누가 보내는지 알 수 있는 UA
USER_AGENT = "raddit-reddit/0.2 (+https://github.com/qkrehgus714/raddit)"
_TIMEOUT = 20  # 초 — 수집 스레드에서만 쓰므로 RPC 응답 시간과 무관
_RETRIES_422 = 2  # 422("Timeout. Maybe slow down a bit")는 짧게 재시도
_RETRY_WAIT = 3.0  # 초

_REMOVED_TEXT = {"[removed]", "[deleted]"}


class ArchiveError(Exception):
    """아카이브 호출 실패 — 수집 주기의 해당 서브레딧만 건너뛴다."""


class RateLimited(ArchiveError):
    """429 — 이번 수집 주기를 멈추고 다음 주기로 넘긴다."""

    def __init__(self, reset: Optional[float]):
        super().__init__(f"rate limited (reset={reset})")
        self.reset = reset


_TICKER_RE_CACHE: dict[str, re.Pattern[str]] = {}


def _title_has_ticker(title: str, ticker: str) -> bool:
    """title 안에 ticker 가 독립된 대문자 토큰(또는 $티커) 으로 등장하는지.

    일반 영어단어 티커(SO/ON/BIG/LOVE/RUN) 의 소문자 노이즈를 제거하기 위해
    대소문자를 구분한다 — ticker 는 항상 대문자이므로 title 의 대문자 표기와만
    매치된다. 단어 경계는 영숫자 인접을 배제해 GME 가 'GMENTS' 안에 묻히지 않게 한다.
    """
    pat = _TICKER_RE_CACHE.get(ticker)
    if pat is None:
        pat = re.compile(rf"(?<![A-Za-z0-9])\$?{re.escape(ticker)}(?![A-Za-z0-9])")
        _TICKER_RE_CACHE[ticker] = pat
    return pat.search(title or "") is not None


def _is_removed(raw: dict) -> bool:
    return (
        (raw.get("selftext") or "").strip() in _REMOVED_TEXT
        or bool(raw.get("removed_by_category"))
        or raw.get("author") == "[deleted]"
        or (raw.get("title") or "").strip().lower() in {"[deleted by user]", "[removed]", "[deleted]"}
    )


def _items(data: dict) -> list[dict]:
    return [x for x in (data or {}).get("data") or [] if isinstance(x, dict)]


def removed_ids(data: dict) -> list[str]:
    """응답 안에서 삭제·제거 표시된 글의 id — 이미 저장된 글을 지우는 데 쓴다."""
    return [str(x["id"]) for x in _items(data) if x.get("id") and _is_removed(x)]


def parse_posts(data: dict) -> list[dict]:
    """Arctic Shift 응답 → [{id, title, subreddit, created_utc, url}] (삭제 글 제외).

    Arctic Shift 의 `url` 은 외부 링크(이미지 등)라 쓰지 않고 permalink 로 만든다.
    """
    out: list[dict] = []
    for raw in _items(data):
        pid, title, sub, ts = raw.get("id"), raw.get("title"), raw.get("subreddit"), raw.get("created_utc")
        if not pid or not title or not sub or isinstance(ts, bool):
            continue
        try:
            ts = int(ts)
        except (TypeError, ValueError):
            continue
        if _is_removed(raw):
            continue
        permalink = raw.get("permalink") or f"/r/{sub}/comments/{pid}/"
        out.append({
            "id": str(pid),
            "title": str(title),
            "subreddit": str(sub),
            "created_utc": ts,
            "url": "https://www.reddit.com" + permalink,
        })
    return out


def _reset_seconds(exc: urllib.error.HTTPError) -> Optional[float]:
    h = exc.headers.get("X-RateLimit-Reset") if exc.headers else None
    try:
        return float(h) if h else None
    except ValueError:
        return None


def fetch_page(
    subreddit: str,
    after: int,
    before: Optional[int],
    limit: int = 100,
    sleep: Callable[[float], None] = time.sleep,
) -> dict:
    """서브레딧 최신 글 한 페이지 (created_utc 내림차순, after < t < before)."""
    params = {"subreddit": subreddit, "sort": "desc", "limit": limit, "after": int(after)}
    if before is not None:
        params["before"] = int(before)
    url = f"{ARCHIVE_URL}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    for attempt in range(_RETRIES_422 + 1):
        try:
            with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
                body = resp.read()
            break
        except urllib.error.HTTPError as exc:
            if exc.code == 429:
                raise RateLimited(_reset_seconds(exc)) from exc
            if exc.code == 422 and attempt < _RETRIES_422:
                sleep(_RETRY_WAIT * (attempt + 1))
                continue
            raise ArchiveError(f"Arctic Shift 응답 {exc.code}") from exc
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as exc:
            raise ArchiveError(f"Arctic Shift 요청 실패: {exc}") from exc
    try:
        data = json.loads(body)
    except ValueError as exc:
        raise ArchiveError(f"JSON 파싱 실패: {exc}") from exc
    if not isinstance(data, dict) or data.get("error") or data.get("data") is None:
        raise ArchiveError(f"Arctic Shift 오류: {data.get('error') if isinstance(data, dict) else data!r}")
    return data
