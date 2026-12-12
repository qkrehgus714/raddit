"""레딧 언급 6개월 백필 (#199) — Arctic Shift 아카이브로 ApeWisdom 이력 이전 구간을 채운다.

상세 가격 차트의 언급 선은 ApeWisdom 정시 스냅샷(mention_snap)이라 수집을 시작한 2026-12-04
이전이 비어 있다. 언급 순위 상위 N 종목에 대해 아카이브에서 시간별 언급 수를 받아
mention_backfill_* 테이블에 쌓고, 겹치는 구간(12-04 이후)으로 종목별 환산 비율을 낸다.
웹은 비율을 곱해 12-04 이전을 "보관소 추정" 점선으로 그린다(mentionSeries.ts).

2026-12-09 시험에서 확인한 아카이브 동작(모두 이 파일이 처리한다):
  1. 집계 API 에 정시가 아닌 after 를 주면 200 OK + 모든 버킷 0 이 온다 → 창은 항상 UTC 자정 정렬.
     정렬된 창도 합계 0 이면 한 번 더 확인한다.
  2. wallstreetbets 댓글은 7일 창이 거의 항상 422(Timeout) → 2일 창, 실패하면 1일 창.
     나머지 서브레딧은 28일 창(실패하면 7일 → 1일로 나눔).
  3. 시간 버킷 라벨이 실제 UTC 가 아니라 베를린 시각 기준으로 밀려 있다(라벨 = 실제 − 1h, 서머타임 − 2h).
  4. 집계 API 의 키워드 매칭은 대소문자를 무시한다 → NET·ON 같은 일반 단어 티커는 원문을 받아
     대문자 독립 토큰 또는 $티커만 센다(ApeWisdom·raddit-reddit 제목 매칭과 같은 규칙).
     목록에 없더라도 겹침 비율이 SWITCH_RATIO 미만이면 원문 방식으로 바꿔 다시 받는다.

운영: systemd 타이머가 하루 한 번 돌린다(deploy/aws/raddit-backfill@.{service,timer}).
상위 목록을 새로 뽑아 아직 안 받은 종목만 받고, 받은 창은 건너뛴다(재시작·멱등).
일반 티커 한 종목 약 1시간(요청 ~900회, 422 재시도 포함), 원문 방식은 5시간 이상 — 상위 30 종목 첫 실행은 약 1.5~2일.

    python backfill.py               # 상위 BACKFILL_TOP(30) 종목
    python backfill.py --tickers GME TSLA
    python backfill.py --status      # 진행 상황
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import os
import re
import sqlite3
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Callable, Iterable, Optional

log = logging.getLogger("raddit-reddit.backfill")

BASE_URL = "https://arctic-shift.photon-reddit.com/api"
USER_AGENT = "raddit-backfill/0.1 (+https://github.com/qkrehgus714/raddit)"
SOURCE = "arctic_shift"

# ApeWisdom 이 보는 서브레딧에 가깝게 (2026-12-09 시험과 같은 9곳)
SUBS = ("wallstreetbets", "stocks", "options", "WallStreetbetsELITE", "Wallstreetbetsnew",
        "SPACs", "investing", "Daytrading", "pennystocks")
KINDS = ("comments", "posts")
DAY = 86400
EST_DAYS = 183          # ApeWisdom 이력 시작 전 이만큼(약 6개월)
OVERLAP_DAYS = 28       # 보정용 겹침 구간 상한 — 그 뒤로는 ApeWisdom 실측만 쓴다
MIN_OVERLAP = 48        # 보정에 필요한 최소 정시 스냅샷 수
MIN_CORR = 0.6          # 이 상관 미만이면 표시하지 않는다(시험: 일반 티커 0.77~0.98, NET 집계 0.36)
SWITCH_RATIO = 0.3      # 집계 비율이 이보다 작으면 일반 단어 오탐 — 원문 방식으로 바꾼다(NET 0.08)
DEFAULT_TOP = 30
DEFAULT_SMALL = 70      # 상위 N 에 더해 받는 $5 미만 소형주 수(합계 약 100) — 소형주가 raddit 의 본래 관심사
SMALL_PRICE = 5.0       # 소형주 기준가(마지막 시세)
DEFAULT_INTERVAL = 2.0  # 초 — 요청 간 최소 간격(시험 1.5초, raddit-reddit 수집기와 나눠 쓰므로 여유)
WIDE_DAYS = 28
RAW_PAGE = 25           # 원문 페이지 크기 — 오래된 WSB 댓글은 limit 100 이면 서버 시간 초과(실측), 10~25 는 통과
RAW_TRIES_422 = 2       # 원문 요청은 422 두 번이면 창을 나눈다
RAW_MAX_ITEMS = 3000    # 원문 방식 창 하나의 건수 상한 — 넘으면 너무 흔한 단어(IT·YOU·ET)로 보고 포기
TOO_COMMON_NOTE = "원문이 너무 흔한 단어"
WORD_SKIP_NOTE = "일반 단어 소형주"   # 소형주 풀에서는 원문 방식(종목당 9~13시간)을 쓰지 않고 뺀다
ZERO_RECHECK_WAIT = 2   # 초 — 합계 0 응답을 다시 볼 때 쉬는 시간(소형주는 창 대부분이 0 이라 10초면 종목당 30분 넘게 늘어난다)
WSB_COMMENT_DAYS = 2
RETRY_BASE_422 = 5      # 초 — 422 재시도 대기 5·10·20… (지수)
RETRY_BASE_ERR = 10     # 초 — 네트워크·5xx 재시도 대기 10·20
RETRY_COOLDOWN = 120    # 초 — 실패 청크를 같은 실행 안에서 다시 받기 전 쉬는 시간

# 신호에서 빼는 티커(웹 signals.ts NOISE_TICKERS 와 같은 목록) — 언급이 거의 전부 다른 뜻
NOISE_TICKERS = frozenset({"AG", "PB", "SF", "GLP", "ATS"})
# 처음부터 원문 방식으로 세는 일반 단어 티커(웹 WORD_TICKERS ∪ 수집기 COMMON_WORD_TICKERS ∪ 시험 실측).
# 2글자 이하는 전부 원문 방식. 목록 밖이라도 겹침 비율이 낮으면 자동으로 원문 방식으로 바뀐다.
WORD_TICKERS = frozenset({
    "IT", "ES", "YOU", "PR", "AGI", "ARR", "AM", "GOAT", "TIL", "ALL", "ONE", "ON", "SO",
    "BIG", "RUN", "LOVE", "DD", "CEO", "EV", "AI", "OPEN", "NOW", "IQ",
    "CAT", "FUN", "GOOD", "BEST", "REAL", "CASH", "PLAY", "LIFE", "HOME", "NEWS", "TECH", "MOON",
    "NET", "CAN", "ARE", "FOR", "OUT", "SEE", "WELL", "HUGE", "LOW", "KEY", "PEAK", "RACE", "FAST",
})

# 소형주 풀에서 뺄 일반 영어 단어·약어 티커(대소문자 무시 집계로는 엉뚱한 글이 섞인다). 목록 밖이라도
# 겹침 비율이 SWITCH_RATIO 미만이면 소형주는 원문으로 바꾸지 않고 같은 이유로 뺀다.
SMALL_WORDS = frozenset({
    "API", "CIA", "LOT", "RIG", "SOS", "MMA", "SOC", "WTI", "UP", "DC", "EU",
    "LINK", "LOOP", "BULL", "HERE", "EDIT", "LIVE", "HOUR", "GROW", "SELF", "MOVE", "MARK", "BOLD",
    "LUCK", "DARE", "MEDS", "PLUG", "HIVE", "KEEL", "STEM", "POET", "GOGO", "BEAM", "HOPE", "WISH",
    "FREE", "SAVE", "SAFE", "RENT", "WORK", "TALK", "WAVE", "FAT", "BOX", "CARS", "GAME", "SHOP",
    "TRIP", "DOG", "JOB", "LAND", "GOLD", "PAY", "HUT", "VERY", "BEST", "TRUE", "BOOM",
})


def word_like(ticker: str) -> bool:
    """소형주 풀에서 뺄 단어형 티커 — 2글자 이하, 원문 방식 목록, 소형주 단어 목록."""
    return len(ticker) <= 2 or ticker in WORD_TICKERS or ticker in SMALL_WORDS


# ── 시간 ──

def _last_sunday_0100(year: int, month: int) -> int:
    for day in range(31, 24, -1):
        try:
            d = datetime(year, month, day, 1, tzinfo=timezone.utc)
        except ValueError:
            continue
        if d.weekday() == 6:
            return int(d.timestamp())
    raise AssertionError("unreachable")


def berlin_offset_h(t: int) -> int:
    """그 시각 베를린의 UTC 오프셋(시간). EU 규칙: 3월·10월 마지막 일요일 01:00 UTC 전환."""
    y = datetime.fromtimestamp(t, timezone.utc).year
    return 2 if _last_sunday_0100(y, 3) <= t < _last_sunday_0100(y, 10) else 1


def label_to_utc(label: str) -> int:
    """집계 버킷 라벨 → 실제 UTC 시각(초). 라벨 = 실제 − 그 실제 시각의 베를린 오프셋(시험 실측).

    서머타임 전환 시각에는 라벨 시각의 오프셋과 실제 시각의 오프셋이 다르므로, 후보(+1h·+2h) 중
    자기 오프셋으로 같은 라벨을 만드는 쪽을 고른다. 봄 전환(두 실제 시각이 같은 라벨)은 이른 쪽.
    """
    t = int(datetime.fromisoformat(label.replace("Z", "+00:00")).timestamp())
    for h in (1, 2):
        if berlin_offset_h(t + 3600 * h) == h:
            return t + 3600 * h
    return t + 3600 * berlin_offset_h(t)  # 도달하지 않음(가을 전환에도 +1 이 맞는다) — 안전망


def _iso(t: int) -> str:
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")


def windows(start: int, end: int, days: int) -> list[tuple[int, int]]:
    """[start, end) 를 days 일 창으로. 시작은 UTC 자정이어야 한다(비정시 after 함정)."""
    if start % DAY:
        raise ValueError(f"창 시작이 UTC 자정이 아님: {_iso(start)}")
    out = []
    a = start
    while a < end:
        b = min(end, a + days * DAY)
        out.append((a, b))
        a = b
    return out


# ── 원문 카운트 규칙 ──

_RULES: dict[str, tuple[re.Pattern[str], re.Pattern[str]]] = {}


def text_mentions(text: str, ticker: str) -> bool:
    """대문자 독립 토큰(GMENTS·internet 제외) 또는 $티커(대소문자 무관)면 언급."""
    r = _RULES.get(ticker)
    if r is None:
        tk = re.escape(ticker)
        r = (re.compile(rf"(?<![A-Za-z0-9$])\$?{tk}(?![A-Za-z0-9])"),
             re.compile(rf"(?<![A-Za-z0-9])\${tk}(?![A-Za-z0-9])", re.I))
        _RULES[ticker] = r
    text = text or ""
    return r[0].search(text) is not None or r[1].search(text) is not None


def initial_method(ticker: str) -> str:
    return "raw" if len(ticker) <= 2 or ticker in WORD_TICKERS else "agg"


# ── 아카이브 클라이언트 ──

class ArchiveError(Exception):
    """요청 실패(네트워크·5xx·형식 오류)."""


class Timeout422(ArchiveError):
    """422 "Timeout. Maybe slow down a bit" — 창이 너무 크거나 서버가 바쁘다."""


class RateLimited(ArchiveError):
    def __init__(self, reset: float):
        super().__init__(f"429 (reset={reset})")
        self.reset = reset


class TooCommon(Exception):
    """원문이 너무 많다 — 일반 단어(IT·YOU·ET)라 페이지로 넘겨 셀 수 없다. 그 종목은 표시에서 뺀다."""


class ChunkFailed(Exception):
    """1일 창까지 나눠도 받지 못했다 — 이 청크는 다음 실행에서 다시 받는다."""


def _reset_seconds(raw: Optional[str], default: float = 30.0) -> float:
    """429 의 x-ratelimit-reset(초). 숫자가 아니거나 음수·무한이면 기본값."""
    try:
        v = float(raw) if raw is not None else default
    except ValueError:
        return default
    return v if math.isfinite(v) and v >= 0 else default


def http_fetch(path: str, params: dict) -> list:
    url = f"{BASE_URL}/{path}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            body = json.loads(r.read())
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise RateLimited(_reset_seconds(e.headers.get("x-ratelimit-reset") if e.headers else None))
        if e.code == 422:
            raise Timeout422("422")
        raise ArchiveError(f"HTTP {e.code}")
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
        raise ArchiveError(repr(e))
    data = body.get("data") if isinstance(body, dict) else None
    if not isinstance(data, list):
        raise ArchiveError("응답에 data 목록이 없음")
    return data


class Client:
    """요청 간격·재시도. fetch(path, params) → list 는 테스트가 바꿔 끼운다."""

    def __init__(self, fetch: Callable[[str, dict], list] = http_fetch, sleep: Callable[[float], None] = time.sleep,
                 interval: float = DEFAULT_INTERVAL, tries_422: int = 3, raw_page: int = RAW_PAGE,
                 clock: Callable[[], float] = time.monotonic):
        self.fetch, self.sleep, self.interval = fetch, sleep, interval
        self.tries_422, self.raw_page, self.clock = tries_422, raw_page, clock
        self._last = -1e9
        self.requests = 0

    def _pace(self) -> None:
        wait = self._last + self.interval - self.clock()
        if wait > 0:
            self.sleep(wait)
        self._last = self.clock()

    def get(self, path: str, params: dict, tries_422: Optional[int] = None) -> list:
        n422 = nerr = nrate = 0
        tries_422 = tries_422 or self.tries_422
        while True:
            self._pace()
            self.requests += 1
            try:
                return self.fetch(path, params)
            except RateLimited as e:
                nrate += 1
                if nrate > 5:
                    raise
                self.sleep(e.reset + 1)
            except Timeout422:
                n422 += 1
                if n422 >= tries_422:
                    raise
                self.sleep(RETRY_BASE_422 * 2 ** (n422 - 1))
            except ArchiveError:
                nerr += 1
                if nerr > 2:
                    raise
                self.sleep(RETRY_BASE_ERR * 2 ** (nerr - 1))


def _pieces(a: int, b: int, size: int) -> list[tuple[int, int]]:
    return [(x, min(b, x + size)) for x in range(a, b, size)]


def _with_split(fn: Callable[[int, int], dict[int, int]], a: int, b: int, min_span: int = DAY) -> dict[int, int]:
    """창 하나를 받는다. 실패하면 더 작은 창(7일 → 1일 → 6시간 → 1시간)으로 나눠 받는다.

    min_span 보다 작게는 나누지 않는다 — 집계는 1일(자정 정렬 유지), 원문은 1시간. 그래도 실패하면 ChunkFailed.
    """
    try:
        return fn(a, b)
    except ArchiveError as e:
        if b - a <= min_span:
            raise ChunkFailed(f"{_iso(a)}~{_iso(b)}: {e}") from e
    span = b - a
    size = next(s for s in (7 * DAY, DAY, 6 * 3600, 3600) if s < span)
    out: dict[int, int] = {}
    for x, y in _pieces(a, b, max(size, min_span)):
        for h, n in _with_split(fn, x, y, min_span).items():
            out[h] = out.get(h, 0) + n
    return out


def _agg_rows(rows: list) -> list[tuple[str, int]]:
    """집계 응답 검사 — 행마다 created_utc 문자열과 0 이상 정수 count. 아니면 ArchiveError(0 건으로 저장하지 않음)."""
    out = []
    for r in rows:
        if not isinstance(r, dict) or not isinstance(r.get("created_utc"), str):
            raise ArchiveError(f"집계 행 형식 오류: {r!r}"[:200])
        try:
            n = int(r.get("count"))
            datetime.fromisoformat(r["created_utc"].replace("Z", "+00:00"))
        except (TypeError, ValueError):
            raise ArchiveError(f"집계 행 형식 오류: {r!r}"[:200]) from None
        if n < 0:
            raise ArchiveError(f"집계 count 음수: {r!r}"[:200])
        out.append((r["created_utc"], n))
    return out


def fetch_agg(c: Client, ticker: str, sub: str, kind: str, a: int, b: int) -> dict[int, int]:
    """집계 API — 실제 UTC 시각(초) → 글/댓글 수. 대소문자 무시 매칭이라 일반 단어 티커엔 쓰지 않는다."""
    def one(x: int, y: int) -> dict[int, int]:
        p = {"subreddit": sub, "aggregate": "created_utc", "frequency": "hour",
             "after": _iso(x), "before": _iso(y), ("body" if kind == "comments" else "query"): ticker}
        rows = _agg_rows(c.get(f"{kind}/search/aggregate", p))
        if not any(n for _, n in rows):
            # 정렬된 창의 0 은 대개 진짜 0 이지만, 시험에서 0 으로 잘못 온 응답이 있었다 — 한 번 더 본다
            c.sleep(ZERO_RECHECK_WAIT)
            rows = _agg_rows(c.get(f"{kind}/search/aggregate", p))
        out: dict[int, int] = {}
        for label, n in rows:
            if n:
                h = label_to_utc(label)
                if x <= h < y:
                    out[h] = out.get(h, 0) + n
        return out
    return _with_split(one, a, b)


def fetch_raw(c: Client, ticker: str, sub: str, kind: str, a: int, b: int,
              max_pages: Optional[int] = None) -> dict[int, int]:
    """원문을 받아 대문자/$ 규칙으로 센다. 한 글·댓글 안 여러 번은 1회. 시각은 created_utc(실제 UTC)."""
    if max_pages is None:
        max_pages = max(1, RAW_MAX_ITEMS // c.raw_page)

    def one(x: int, y: int) -> dict[int, int]:
        out: dict[int, int] = {}
        seen: set[str] = set()
        after = x
        for _ in range(max_pages):
            p = {"subreddit": sub, "limit": c.raw_page, "sort": "asc", "after": after, "before": y,
                 "fields": "id,created_utc,body" if kind == "comments" else "id,created_utc,title,selftext",
                 ("body" if kind == "comments" else "query"): ticker}
            # 원문 검색 422 는 대개 창이 커서다 — 오래 재시도하지 말고 빨리 나눈다
            page = c.get(f"{kind}/search", p, tries_422=RAW_TRIES_422)
            fresh = 0
            for it in page:
                iid = str(it.get("id"))
                if iid in seen:
                    continue
                seen.add(iid)
                fresh += 1
                text = it.get("body") if kind == "comments" else f"{it.get('title') or ''}\n{it.get('selftext') or ''}"
                if text_mentions(text or "", ticker):
                    h = int(it["created_utc"]) // 3600 * 3600
                    out[h] = out.get(h, 0) + 1
            if len(page) < c.raw_page:
                return out
            nxt = int(page[-1]["created_utc"])  # 같은 초의 글은 id 로 중복 제거
            if not fresh:
                # 꽉 찬 페이지인데 새 글이 없거나 커서가 그대로 — 같은 초에 한 페이지 넘게 있다. 완료로 두지 않는다
                raise ArchiveError(f"원문 커서가 {_iso(after)} 에서 진행하지 않음")
            after = nxt
        raise TooCommon(f"{sub}/{kind} {_iso(x)}~{_iso(y)} 원문 {max_pages * c.raw_page}건 초과")
    out: dict[int, int] = {}
    for x, y in _pieces(a, b, DAY):  # 원문은 하루 창부터(오래된 WSB 댓글은 이틀 창이 거의 늘 시간 초과)
        for h, n in _with_split(one, x, y, min_span=3600).items():
            out[h] = out.get(h, 0) + n
    return out


# ── 저장소 ──

SCHEMA = """
CREATE TABLE IF NOT EXISTS mention_backfill (
  ticker      TEXT PRIMARY KEY,
  source      TEXT NOT NULL DEFAULT 'arctic_shift',
  method      TEXT NOT NULL,              -- 'agg'(집계 API) | 'raw'(원문 + 대문자/$ 규칙)
  status      TEXT NOT NULL,              -- 'pending' | 'partial' | 'waiting' | 'ready' | 'excluded'
  rank        INTEGER,                    -- 마지막으로 뽑혔을 때 순위
  ratio       REAL,                       -- ApeWisdom / 보관소 (겹침 구간 정시 스냅샷 중앙값)
  corr        REAL,                       -- 겹침 구간 피어슨 상관
  n_overlap   INTEGER,
  est_from    INTEGER,                    -- 보관소 구간 시작(초)
  hist_start  INTEGER,                    -- ApeWisdom 이력 시작 날 자정(초) — 추정선은 이 전까지
  overlap_end INTEGER,                    -- 보정 구간 끝
  cal_from    INTEGER,
  pool        TEXT,                       -- 'top'(언급 상위 N) | 'small'($5 미만 소형주)                    -- 보정 구간 시작(이력 시작, 늦게 상위에 든 종목은 처음 잡힌 날)
  note        TEXT,
  updated_at  INTEGER
);
CREATE TABLE IF NOT EXISTS mention_backfill_hour (
  ticker TEXT NOT NULL, sub TEXT NOT NULL, kind TEXT NOT NULL,
  ts     INTEGER NOT NULL,                -- 실제 UTC 정시(초)
  n      INTEGER NOT NULL,
  PRIMARY KEY (ticker, sub, kind, ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mention_backfill_chunk (
  ticker TEXT NOT NULL, sub TEXT NOT NULL, kind TEXT NOT NULL,
  after  INTEGER NOT NULL, before INTEGER NOT NULL, done_at INTEGER NOT NULL,
  PRIMARY KEY (ticker, sub, kind, after)
) WITHOUT ROWID;
"""


class Store:
    def __init__(self, path: str):
        self.con = sqlite3.connect(path, timeout=60)
        self.con.row_factory = sqlite3.Row
        if path != ":memory:":
            self.con.execute("PRAGMA journal_mode = WAL")
        self.con.execute("PRAGMA busy_timeout = 60000")
        self.con.executescript(SCHEMA)
        cols = {r["name"] for r in self.con.execute("PRAGMA table_info(mention_backfill)")}
        if "cal_from" not in cols:  # 2026-12-10 이전에 만든 테이블
            self.con.execute("ALTER TABLE mention_backfill ADD COLUMN cal_from INTEGER")
        if "pool" not in cols:  # 2026-12-12 이전
            self.con.execute("ALTER TABLE mention_backfill ADD COLUMN pool TEXT")
        self.con.commit()

    def hist_start(self) -> Optional[int]:
        r = self.con.execute("SELECT MIN(ts) AS t FROM mention_snap").fetchone()
        return None if r["t"] is None else int(r["t"]) // DAY * DAY

    def first_snap_day(self, ticker: str) -> Optional[int]:
        r = self.con.execute("SELECT MIN(ts) AS t FROM mention_snap WHERE ticker = ?", (ticker,)).fetchone()
        return None if r["t"] is None else int(r["t"]) // DAY * DAY

    def ensure_ticker(self, ticker: str, method: str, rank: Optional[int], pool: Optional[str] = None) -> None:
        """없으면 넣고, 있으면 순위·풀만 고친다. 상위 풀이 소형주 풀보다 우선(둘 다면 'top')."""
        with self.con:
            self.con.execute(
                "INSERT INTO mention_backfill (ticker, source, method, status, rank, pool, updated_at) "
                "VALUES (?,?,?,?,?,?,?) "
                "ON CONFLICT(ticker) DO UPDATE SET rank = COALESCE(excluded.rank, mention_backfill.rank), "
                "pool = CASE WHEN mention_backfill.pool = 'top' OR excluded.pool IS NULL "
                "THEN COALESCE(mention_backfill.pool, excluded.pool) ELSE excluded.pool END",
                (ticker, SOURCE, method, "pending", rank, pool, int(time.time())))

    def ticker(self, ticker: str) -> Optional[dict]:
        r = self.con.execute("SELECT * FROM mention_backfill WHERE ticker = ?", (ticker,)).fetchone()
        return dict(r) if r else None

    def tickers(self) -> list[dict]:
        return [dict(r) for r in self.con.execute(
            "SELECT * FROM mention_backfill ORDER BY rank IS NULL, rank, ticker")]

    def update(self, ticker: str, **cols) -> None:
        cols["updated_at"] = int(time.time())
        keys = ", ".join(f"{k} = ?" for k in cols)
        with self.con:
            self.con.execute(f"UPDATE mention_backfill SET {keys} WHERE ticker = ?", (*cols.values(), ticker))

    def done_chunks(self, ticker: str) -> dict[tuple[str, str, int], int]:
        return {(r["sub"], r["kind"], r["after"]): r["before"] for r in self.con.execute(
            "SELECT sub, kind, after, before FROM mention_backfill_chunk WHERE ticker = ?", (ticker,))}

    def replace_hours(self, ticker: str, sub: str, kind: str, a: int, b: int, hours: dict[int, int],
                      mark: bool = False) -> None:
        """[a, b) 의 그 종목·서브레딧·종류 행을 hours 로 바꾼다(다시 받아도 행이 늘지 않음). mark 면 청크 완료 기록."""
        with self.con:
            self.con.execute("DELETE FROM mention_backfill_hour WHERE ticker=? AND sub=? AND kind=? AND ts>=? AND ts<?",
                             (ticker, sub, kind, a, b))
            self.con.executemany("INSERT INTO mention_backfill_hour (ticker, sub, kind, ts, n) VALUES (?,?,?,?,?)",
                                 [(ticker, sub, kind, h, n) for h, n in sorted(hours.items()) if n and a <= h < b])
            if mark:
                self.con.execute("INSERT OR REPLACE INTO mention_backfill_chunk VALUES (?,?,?,?,?,?)",
                                 (ticker, sub, kind, a, b, int(time.time())))

    def hourly(self, ticker: str, a: int, b: int) -> dict[int, int]:
        return {r["ts"]: r["n"] for r in self.con.execute(
            "SELECT ts, SUM(n) AS n FROM mention_backfill_hour WHERE ticker=? AND ts>=? AND ts<? GROUP BY ts",
            (ticker, a, b))}

    def reset(self, ticker: str, method: str) -> None:
        with self.con:
            self.con.execute("DELETE FROM mention_backfill_hour WHERE ticker = ?", (ticker,))
            self.con.execute("DELETE FROM mention_backfill_chunk WHERE ticker = ?", (ticker,))
            self.con.execute("UPDATE mention_backfill SET method=?, status='pending', ratio=NULL, corr=NULL, "
                             "n_overlap=NULL WHERE ticker=?", (method, ticker))

    def snaps(self, ticker: str, a: int, b: int) -> list[tuple[int, int]]:
        return [(r["ts"], r["mentions"]) for r in self.con.execute(
            "SELECT ts, mentions FROM mention_snap WHERE ticker=? AND ts>=? AND ts<=? ORDER BY ts", (ticker, a, b))]


# ── 계획·실행·보정 ──

def plan(est_from: int, overlap_end: int, hist_start: Optional[int] = None,
         cal_from: Optional[int] = None) -> list[tuple[str, str, int, int]]:
    """받을 창. 보정 구간이 이력 시작에서 떨어져 있으면(늦게 상위에 든 종목) 추정 구간 + 보정 구간 둘로."""
    spans = [(est_from, overlap_end)]
    if hist_start is not None and cal_from is not None and cal_from > hist_start:
        spans = [(est_from, hist_start), (cal_from, overlap_end)]
    out = []
    for sub in SUBS:
        for kind in KINDS:
            days = WSB_COMMENT_DAYS if (sub, kind) == ("wallstreetbets", "comments") else WIDE_DAYS
            for x, y in spans:
                out += [(sub, kind, a, b) for a, b in windows(x, y, days)]
    return out


def cal_window(store: Store, ticker: str, hist_start: int, now: int) -> tuple[int, int, int]:
    """종목별 보정 구간 (받기 시작, 스냅샷 시작, 끝).

    처음부터 목록에 있던 종목은 이력 시작부터 OVERLAP_DAYS. 나중에 상위에 든 종목은 처음 잡힌 날부터
    OVERLAP_DAYS — 그 날 스냅샷은 직전 24시간 보관소 값이 없으므로 이튿날부터 비교한다.
    """
    fd = store.first_snap_day(ticker)
    if fd is None or fd <= hist_start:
        cal_from, snap_from = hist_start, hist_start
    else:
        cal_from, snap_from = fd, fd + DAY
    end = min(now // DAY * DAY, cal_from + OVERLAP_DAYS * DAY)
    return cal_from, snap_from, end


def select_top(store: Store, n: int, days: int = 7) -> list[str]:
    """최근 days 일 ApeWisdom 정시 스냅샷의 언급 합(= 목록 밖 0 으로 본 평균) 상위 n."""
    r = store.con.execute("SELECT MAX(ts) AS t FROM mention_snap").fetchone()
    if r["t"] is None:
        return []
    rows = store.con.execute(
        "SELECT ticker, SUM(mentions) AS s FROM mention_snap WHERE ts > ? GROUP BY ticker ORDER BY s DESC, ticker",
        (int(r["t"]) - days * DAY,))
    out = []
    for row in rows:
        t = row["ticker"]
        if t in NOISE_TICKERS or not re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,9}", t):
            continue
        out.append(t)
        if len(out) >= n:
            break
    return out


def select_small(store: Store, n: int, exclude: Iterable[str] = (), price: float = SMALL_PRICE,
                 extra: Iterable[str] = ()) -> list[str]:
    """언급 이력(mention_snap)에 나온 종목 중 시세 이력에서 한 번이라도 price 미만이던 소형주 n 개.

    extra(운영자가 지정한 종목)를 맨 앞에 두고, 나머지는 신호 이벤트(signal_event)가 많은 순 → 이력 전체 언급 합.
    단어형 티커(word_like)는 세지 않는다 — 대소문자 무시 집계로는 다른 뜻이 섞이고 원문 방식은 너무 느리다.
    """
    has = {r[0] for r in store.con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "quote_snap" not in has:
        return []
    sig = ("(SELECT COUNT(*) FROM signal_event e WHERE e.ticker = m.ticker)" if "signal_event" in has else "0")
    rows = store.con.execute(f"""
        WITH lp AS (SELECT ticker, MIN(price) AS price FROM quote_snap WHERE price > 0 GROUP BY ticker),
        m AS (SELECT ticker, SUM(mentions) AS s FROM mention_snap GROUP BY ticker)
        SELECT m.ticker AS ticker, {sig} AS sig, m.s AS s FROM m JOIN lp ON lp.ticker = m.ticker
        WHERE lp.price < ? ORDER BY sig DESC, s DESC, m.ticker""", (price,))
    skip = set(exclude)
    out: list[str] = []
    for t in [x.upper() for x in extra] + [row["ticker"] for row in rows]:
        if t in skip or t in out or t in NOISE_TICKERS or word_like(t) or not re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,9}", t):
            continue
        out.append(t)
        if len(out) >= n:
            break
    return out


def queue_order(rows: list[dict]) -> list[str]:
    """한 실행에서 받을 순서. 느린 원문 방식은 맨 뒤로 — 소형주가 그 뒤에서 하루씩 기다리지 않게.

    0 이어받기(집계, 청크 일부 받음) · 1 소형주(집계) · 2 상위(집계) · 3 이미 ready(겹침 끝만 다시) · 4 원문
    """
    def key(r: dict) -> tuple:
        if r["status"] == "ready":
            g = 3
        elif r["method"] == "raw":
            g = 4
        elif r.get("_chunks"):
            g = 0
        elif r.get("pool") == "small":
            g = 1
        else:
            g = 2
        return (g, r["rank"] is None, r["rank"] or 0, r["ticker"])
    return [r["ticker"] for r in sorted(rows, key=key)]


def _skipped(row: Optional[dict]) -> bool:
    note = (row or {}).get("note") or ""
    return bool(row) and row["status"] == "excluded" and note.startswith((TOO_COMMON_NOTE, WORD_SKIP_NOTE))


def run_ticker(store: Store, c: Client, ticker: str, chunks: Iterable[tuple[str, str, int, int]],
               progress: Optional[Callable[[int, int], None]] = None) -> tuple[int, int]:
    """받지 않은(또는 끝이 늘어난) 창만 받는다. (받은 청크 수, 실패한 청크 수)."""
    method = (store.ticker(ticker) or {}).get("method") or initial_method(ticker)
    fetch = fetch_raw if method == "raw" else fetch_agg
    done = store.done_chunks(ticker)
    todo = [ch for ch in chunks if done.get((ch[0], ch[1], ch[2]), -1) < ch[3]]
    ok = 0
    # 실패한 청크는 한 바퀴 다 돈 뒤 쉬었다가 한 번 더 — 422 는 서버가 바쁜 순간에 몰려서(실측)
    # 하루 뒤로 미루면 큰 종목(TSLA)은 며칠씩 partial 로 남는다
    for attempt in range(2):
        failed: list[tuple[str, str, int, int]] = []
        if attempt:
            if not todo:
                break
            log.info("%s 실패 청크 %d개 — %d초 쉬고 다시", ticker, len(todo), RETRY_COOLDOWN)
            c.sleep(RETRY_COOLDOWN)
        for i, (sub, kind, a, b) in enumerate(todo):
            try:
                hours = fetch(c, ticker, sub, kind, a, b)
            except TooCommon as e:
                store.update(ticker, status="excluded", note=f"{TOO_COMMON_NOTE} — {e}")
                log.warning("%s 제외: %s", ticker, e)
                return ok, len(failed)
            except ChunkFailed as e:
                failed.append((sub, kind, a, b))
                log.warning("%s %s/%s 청크 실패%s: %s", ticker, sub, kind,
                            " — 다음 실행에서 다시" if attempt else " — 이번 실행 끝에 한 번 더", e)
                continue
            store.replace_hours(ticker, sub, kind, a, b, hours, mark=True)
            ok += 1
            if progress:
                progress(i + 1, len(todo))
        todo = failed
    return ok, len(todo)


def _pearson(x: list[float], y: list[float]) -> float:
    if len(x) < 3 or statistics.pstdev(x) == 0 or statistics.pstdev(y) == 0:
        return float("nan")
    return statistics.correlation(x, y)


def calibrate(store: Store, ticker: str, snap_from: int, overlap_end: int) -> dict:
    """겹침 구간 정시 스냅샷마다 ApeWisdom 24시간 언급 vs 보관소 직전 24시간 합 → 비율·상관.

    ApeWisdom 목록 밖이던 시각은 값이 없으므로 쓰지 않는다(0 으로 보지 않음).
    """
    snaps = [(t, m) for t, m in store.snaps(ticker, snap_from, overlap_end)]
    hours = store.hourly(ticker, snap_from - DAY, overlap_end)
    xs, ys = [], []
    for t, m in snaps:
        xs.append(float(sum(hours.get(t - 3600 * j, 0) for j in range(1, 25))))
        ys.append(float(m))
    n = len(xs)
    info = (store.ticker(ticker) or {})
    if n < MIN_OVERLAP:
        store.update(ticker, status="waiting", n_overlap=n, note=f"겹침 스냅샷 {n} < {MIN_OVERLAP}")
        return {"status": "waiting", "n": n}
    rs = [y / x for x, y in zip(xs, ys) if x > 0]
    ratio = statistics.median(rs) if rs else float("nan")
    corr = _pearson(xs, ys)
    if info.get("method") == "agg" and (not rs or ratio < SWITCH_RATIO) and info.get("pool") == "small":
        # 소형주는 원문 방식(9~13시간)으로 바꾸지 않는다 — 단어형으로 보고 뺀다
        store.update(ticker, status="excluded", ratio=None, corr=None, n_overlap=n,
                     note=f"{WORD_SKIP_NOTE} — 집계 비율 {ratio:.2f} < {SWITCH_RATIO}")
        return {"status": "excluded", "n": n, "ratio": ratio, "corr": corr}
    if info.get("method") == "agg" and (not rs or ratio < SWITCH_RATIO):
        store.reset(ticker, "raw")
        store.update(ticker, note=f"집계 비율 {ratio:.2f} < {SWITCH_RATIO} — 일반 단어 오탐으로 보고 원문 방식으로 다시")
        return {"status": "pending", "n": n, "ratio": ratio, "corr": corr}
    ok = rs and not math.isnan(corr) and corr >= MIN_CORR
    status = "ready" if ok else "excluded"
    store.update(ticker, status=status, ratio=None if math.isnan(ratio) else round(ratio, 4),
                 corr=None if math.isnan(corr) else round(corr, 4), n_overlap=n,
                 note=None if ok else f"상관 {corr:.2f} < {MIN_CORR}")
    return {"status": status, "n": n, "ratio": ratio, "corr": corr}


def coverage(store: Store, ticker: str) -> Callable[[int, int], bool]:
    """받은 청크로 [a, b) 가 모든 서브레딧·종류(SUBS × KINDS)에서 다 받아졌는지 보는 함수."""
    spans: dict[tuple[str, str], list[list[int]]] = {}
    for r in store.con.execute("SELECT sub, kind, after, before FROM mention_backfill_chunk WHERE ticker = ? "
                               "ORDER BY sub, kind, after", (ticker,)):
        lst = spans.setdefault((r["sub"], r["kind"]), [])
        if lst and r["after"] <= lst[-1][1]:
            lst[-1][1] = max(lst[-1][1], r["before"])
        else:
            lst.append([r["after"], r["before"]])

    def covered(a: int, b: int) -> bool:
        for combo in ((sub, kind) for sub in SUBS for kind in KINDS):
            if not any(x <= a and b <= y for x, y in spans.get(combo, ())):
                return False
        return True
    return covered


def calibrate_partial(store: Store, ticker: str, snap_from: int, overlap_end: int) -> dict:
    """실패 청크가 남은 종목의 잠정 비율·상관 — 직전 24시간을 다 받은 스냅샷만 쓴다. 상태는 바꾸지 않는다.

    웹은 상관이 MIN_CORR 이상이면 받은 구간만 점선으로 그린다(못 받은 날은 빈 칸). 원문 전환·제외 판단은
    청크를 다 받은 뒤 calibrate 가 한다.
    """
    cov = coverage(store, ticker)
    snaps = [(t, m) for t, m in store.snaps(ticker, snap_from, overlap_end) if cov(t - DAY, t)]
    hours = store.hourly(ticker, snap_from - DAY, overlap_end)
    xs = [float(sum(hours.get(t - 3600 * j, 0) for j in range(1, 25))) for t, _ in snaps]
    ys = [float(m) for _, m in snaps]
    n = len(xs)
    rs = [y / x for x, y in zip(xs, ys) if x > 0]
    if n < MIN_OVERLAP or not rs:
        store.update(ticker, ratio=None, corr=None, n_overlap=n)
        return {"n": n}
    ratio, corr = statistics.median(rs), _pearson(xs, ys)
    store.update(ticker, ratio=round(ratio, 4), corr=None if math.isnan(corr) else round(corr, 4), n_overlap=n)
    return {"n": n, "ratio": ratio, "corr": corr}


def calibrate_only(store: Store, now: Optional[int] = None) -> dict:
    """요청 없이 잠정 보정만 — 실패 청크가 남았거나 받는 중인 종목(partial·pending, 청크 있음)."""
    now = int(now if now is not None else time.time())
    hs = store.hist_start()
    out: dict[str, dict] = {}
    if hs is None:
        return out
    for r in store.tickers():
        if r["status"] not in ("partial", "pending") or r.get("est_from") is None:
            continue
        if not store.con.execute("SELECT 1 FROM mention_backfill_chunk WHERE ticker = ? LIMIT 1", (r["ticker"],)).fetchone():
            continue
        _, snap_from, overlap_end = cal_window(store, r["ticker"], hs, now)
        if r.get("overlap_end"):
            overlap_end = min(overlap_end, int(r["overlap_end"]))  # 지난 실행이 받은 끝까지만
        out[r["ticker"]] = calibrate_partial(store, r["ticker"], snap_from, overlap_end)
    return out


def run(store: Store, c: Client, top: int, now: Optional[int] = None, tickers: Optional[list[str]] = None,
        small: int = 0, extra: Iterable[str] = ()) -> dict:
    """하루 한 번 실행 단위: 상위 목록 갱신 → 종목마다 남은 창 받기 → 보정."""
    now = int(now if now is not None else time.time())
    hs = store.hist_start()
    if hs is None:
        log.warning("mention_snap 이 비어 있어 백필할 기준이 없습니다")
        return {}
    est_from = hs - EST_DAYS * DAY
    if now // DAY * DAY <= hs:
        log.info("ApeWisdom 이력이 하루도 안 돼 보정할 수 없습니다 — 내일 다시")
        return {}
    picked = tickers or select_top(store, top)
    for rank, t in enumerate(picked, 1):
        store.ensure_ticker(t, initial_method(t), rank if not tickers else None, None if tickers else "top")
    if not tickers and small > 0:
        for i, t in enumerate(select_small(store, small, exclude=picked, extra=extra)):
            store.ensure_ticker(t, initial_method(t), 100 + i, "small")
    if tickers:
        targets = picked
    else:
        rows = store.tickers()
        for r in rows:
            r["_chunks"] = store.con.execute("SELECT COUNT(*) AS n FROM mention_backfill_chunk WHERE ticker = ?",
                                             (r["ticker"],)).fetchone()["n"]
        targets = queue_order(rows)
    summary: dict[str, str] = {}
    for t in targets:
        if _skipped(store.ticker(t)):
            summary[t] = "excluded"
            continue
        started = time.monotonic()
        cal_from, snap_from, overlap_end = cal_window(store, t, hs, now)
        if overlap_end <= cal_from:
            store.update(t, est_from=est_from, hist_start=hs, cal_from=cal_from, overlap_end=overlap_end,
                         status="waiting", note="보정 구간이 아직 하루도 안 됨")
            summary[t] = "waiting"
            continue
        chunks = plan(est_from, overlap_end, hs, cal_from)
        store.update(t, est_from=est_from, hist_start=hs, cal_from=cal_from, overlap_end=overlap_end)
        for _ in range(2):  # 원문 방식으로 바뀌면 한 번 더
            last = [0.0]

            def progress(i: int, total: int, t=t) -> None:
                if time.monotonic() - last[0] > 60 or i == total:
                    last[0] = time.monotonic()
                    log.info("%s %d/%d 청크 (요청 누계 %d)", t, i, total, c.requests)

            ok, bad = run_ticker(store, c, t, chunks, progress)
            if _skipped(store.ticker(t)):
                summary[t] = "excluded"
                break
            if bad:
                store.update(t, status="partial", note=f"실패 청크 {bad} — 다음 실행에서 다시")
                calibrate_partial(store, t, snap_from, overlap_end)
                summary[t] = "partial"
                break
            res = calibrate(store, t, snap_from, overlap_end)
            summary[t] = res["status"]
            if res["status"] != "pending":
                break
        row = store.ticker(t) or {}
        log.info("%s %s method=%s ratio=%s corr=%s (%.0f초)", t, row.get("status"), row.get("method"),
                 row.get("ratio"), row.get("corr"), time.monotonic() - started)
    return summary


def print_status(store: Store) -> None:
    rows = store.tickers()
    by: dict[str, int] = {}
    for r in rows:
        by[r["status"]] = by.get(r["status"], 0) + 1
        n = store.con.execute("SELECT COUNT(*) AS n FROM mention_backfill_chunk WHERE ticker=?", (r["ticker"],)).fetchone()["n"]
        upd = datetime.fromtimestamp(r["updated_at"] or 0, timezone.utc).strftime("%m-%d %H:%MZ")
        print(f"{r['rank'] or '-':>3} {r['ticker']:<6} {(r.get('pool') or '-'):<5} {r['status']:<8} {r['method']:<3} 청크 {n:>3} "
              f"ratio={r['ratio']} corr={r['corr']} n={r['n_overlap']} {upd} {r['note'] or ''}")
    print("합계", by)


def _lock(path: str):
    """같은 DB 에 백필이 두 개 돌지 않게(서버 Linux 전용, 윈도우 로컬 실행은 건너뜀)."""
    try:
        import fcntl
    except ImportError:
        return None
    import errno
    f = open(path + ".backfill.lock", "w")
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as e:
        f.close()
        if e.errno in (errno.EWOULDBLOCK, errno.EAGAIN, errno.EACCES):
            print("다른 백필이 이미 돌고 있습니다", file=sys.stderr)
            sys.exit(0)
        raise  # 잠금을 못 거는 파일시스템 등 — systemd 에 실패로 남긴다
    return f


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--db", default=os.environ.get("BACKFILL_DB_PATH") or os.environ.get("RADDIT_DB_PATH") or "./data/raddit.db")
    ap.add_argument("--top", type=int, default=int(os.environ.get("BACKFILL_TOP") or DEFAULT_TOP))
    ap.add_argument("--interval", type=float, default=float(os.environ.get("BACKFILL_INTERVAL") or DEFAULT_INTERVAL))
    ap.add_argument("--small", type=int, default=int(os.environ.get("BACKFILL_SMALL") or DEFAULT_SMALL),
                    help="$5 미만 소형주 몇 종목을 더 받을지(0 이면 안 받음)")
    ap.add_argument("--extra", default=os.environ.get("BACKFILL_EXTRA") or "",
                    help="소형주 풀 맨 앞에 넣을 종목(쉼표) — 가격 기준 밖이라도 꼭 받을 종목")
    ap.add_argument("--tickers", nargs="*")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--calibrate-only", action="store_true",
                    help="요청 없이 partial·pending 종목의 잠정 비율·상관만 다시 낸다(돌고 있는 백필과 같이 써도 된다)")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", stream=sys.stdout)
    if a.status:
        print_status(Store(a.db))
        return 0
    if a.calibrate_only:  # 네트워크 없음 — 잠금 없이(돌고 있는 백필과 함께) 쓸 수 있다
        for t, r in calibrate_only(Store(a.db)).items():
            log.info("%s 잠정 n=%s ratio=%s corr=%s", t, r.get("n"), r.get("ratio"), r.get("corr"))
        return 0
    lock = _lock(a.db)  # WAL·스키마 초기화보다 먼저
    store = Store(a.db)
    t0 = time.monotonic()
    c = Client(interval=a.interval)
    summary = run(store, c, a.top, tickers=[t.upper() for t in a.tickers] if a.tickers else None, small=a.small,
                  extra=[x.strip() for x in a.extra.split(",") if x.strip()])
    log.info("끝: %s · 요청 %d · %.1f분", summary, c.requests, (time.monotonic() - t0) / 60)
    del lock
    return 0


if __name__ == "__main__":
    sys.exit(main())
