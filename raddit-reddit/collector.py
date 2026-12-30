"""Arctic Shift 수집 루프 — 서브레딧별 최신 글을 받아 Store 에 쌓는다.

한 주기(collect_once):
  서브레딧마다 sort=desc 로 최신 페이지부터 받아, 마지막으로 본 글 시각에서
  overlap 만큼 뒤까지 내려간다(최초에는 보존 기간 전체 = 백필). overlap 구간을
  다시 받는 이유는 막 올라온 뒤 삭제·제거된 글을 DB 에서 지우기 위해서다.
  요청 사이에는 interval 만큼 쉰다. 서브레딧 하나가 실패해도 나머지는 계속하고,
  429 면 그 주기를 멈춘다. 어떤 경우에도 기존 데이터는 그대로 남는다.
"""
from __future__ import annotations

import logging
import time
from typing import Callable, Iterable, Optional

import reddit
from store import DEFAULT_RETENTION_DAYS, Store

log = logging.getLogger("raddit-reddit.collector")

DEFAULT_INTERVAL = 3.0  # 초 — 요청 간 최소 간격
DEFAULT_OVERLAP = 6 * 3600  # 초 — 재확인 구간
MAX_WAIT = 6 * 3600  # 초 — 원천이 통째로 멈춘 동안 늘리는 대기의 상한
DEFAULT_MAX_PAGES = 60  # 서브레딧당 주기별 상한 (wsb 30일 백필 ≈ 46페이지)


# 종목 전용 서브레딧 — 일반 서브레딧에 제목 글이 거의 없는 종목(IONQ·GME 등)의 근거 게시물.
# 2026-12-07 실측: WSB 의 GME 제목 글은 전부 운영진이 지운 글이고 IONQ 제목 글은 없다.
# 글은 r/IonQ·r/GME·r/Superstonk 에 있다. 전역 제목 검색(title=)은 subreddit 없이는
# 거절되므로, RPC 로 조회된 티커마다 이름이 같은 서브레딧을 찾아 함께 수집한다.
TICKER_SUB_ALIASES: dict[str, tuple[str, ...]] = {
    "GME": ("Superstonk",),
    "AMC": ("amcstock",),
}
DEFAULT_TICKER_MAX_PAGES = 5  # 종목 서브레딧 백필 상한(최신 500건) — r/Superstonk 같은 대형 대비
DEFAULT_WANTED_DAYS = 7  # 최근 이 기간에 조회된 티커만
DEFAULT_WANTED_LIMIT = 40  # 주기당 티커 수 상한
RECHECK_SECONDS = 7 * 86400  # 'none' 판정 후보 재확인 간격
RETRY_ERROR_SECONDS = 86400  # 탐색 요청이 실패한 후보 재시도 간격
_MIN_SUB_POSTS = 3  # 이름 일치 서브레딧을 연결하려면 첫 페이지에 이만큼 글이 있어야
_MIN_TICKER_RATIO = 0.10  # …그리고 제목의 10% 이상이 티커(대문자/$)를 언급해야(r/CAT 같은 무관 서브레딧 배제)


# 이름이 같은 서브레딧을 종목 서브레딧으로 보지 않는 티커 — 일반 단어·약어라 r/AI·r/OPEN 같은
# 무관한 커뮤니티가 제목 비율 검사를 통과할 수 있다(웹 signals.ts WORD_TICKERS 와 같은 취지).
# 2글자 이하는 전부 제외한다. 이 티커들도 별칭(TICKER_SUB_ALIASES)으로는 연결할 수 있다.
COMMON_WORD_TICKERS = frozenset({
    "YOU", "AGI", "ARR", "GOAT", "TIL", "ALL", "ONE", "BIG", "RUN", "LOVE", "CEO", "OPEN", "NOW",
    "CAT", "FUN", "GOOD", "BEST", "REAL", "CASH", "PLAY", "LIFE", "HOME", "NEWS", "TECH", "MOON",
})


def _candidates(ticker: str) -> list[tuple[str, bool]]:
    """(서브레딧 후보, 별칭 여부) — 별칭은 이름이 달라도 그 종목 전용으로 확정된 곳.

    이름 기반 후보(<TICKER>, <TICKER>_Stock)는 3글자 이상·영숫자·일반 단어 아님일 때만.
    """
    out = [(a, True) for a in TICKER_SUB_ALIASES.get(ticker, ())]
    if len(ticker) >= 3 and ticker.isalnum() and ticker not in COMMON_WORD_TICKERS:
        out += [(ticker, False), (f"{ticker}_Stock", False)]
    return out


def _qualifies(ticker: str, posts: list[dict], alias: bool) -> bool:
    if alias:
        return len(posts) > 0
    if len(posts) < _MIN_SUB_POSTS:
        return False
    hits = sum(1 for p in posts if reddit._title_has_ticker(p["title"], ticker))
    return hits / len(posts) >= _MIN_TICKER_RATIO


def collect_once(
    store: Store,
    subreddits: Iterable[str] = reddit.SUBREDDITS,
    fetch_page: Callable[..., dict] = reddit.fetch_page,
    now: Optional[int] = None,
    page_limit: int = 100,
    max_pages: int = DEFAULT_MAX_PAGES,
    retention_days: int = DEFAULT_RETENTION_DAYS,
    overlap: int = DEFAULT_OVERLAP,
    interval: float = DEFAULT_INTERVAL,
    sleep: Callable[[float], None] = time.sleep,
    ticker_max_pages: int = DEFAULT_TICKER_MAX_PAGES,
    wanted_days: int = DEFAULT_WANTED_DAYS,
    wanted_limit: int = DEFAULT_WANTED_LIMIT,
) -> dict:
    now = int(now if now is not None else time.time())
    floor = now - retention_days * 86400
    errors: list[str] = []
    state = {"saved": 0, "first": True}

    def fetch(sub: str, after: int, before: Optional[int]) -> dict:
        if not state["first"]:
            sleep(interval)
        state["first"] = False
        return fetch_page(sub, after=after, before=before, limit=page_limit)

    def store_page(data: dict) -> list[dict]:
        posts = reddit.parse_posts(data)
        state["saved"] += store.upsert(posts, fetched_at=now)
        store.delete_ids(reddit.removed_ids(data))
        return posts

    def collect_sub(sub: str, pages: int, first_page: Optional[dict] = None) -> None:
        # 백필이 한 번 끝까지 돈 서브레딧만 증분으로 받는다. 도중에 끊긴(재배포 등)
        # 백필은 최신 글만 남기므로 latest 기준으로 이어 받으면 과거 구간이 빠진다.
        # 한계: 증분도 pages 페이지까지만 받는다. 마지막 수집 이후 새 글이 pages×100건을 넘으면
        # (장시간 중단 뒤 등) 그 사이 오래된 글은 건너뛴다 — 기본 6곳은 60페이지라 사실상 없고,
        # 종목 서브레딧(5페이지=500건)은 10분 주기에서 닿기 어렵다. 근거 게시물 표시용이라 감수한다.
        backfilled = store.get_meta(f"backfilled:{sub}") is not None
        latest = store.latest_created(sub) if backfilled else None
        after = floor if latest is None else max(floor, latest - overlap)
        # 오래 멈췄다 이어 받는 도중 또 끊기면 최신 글만 저장돼 latest 가 앞서간다. 메우던 시작점을
        # 적어 두고 끝까지 받을 때까지 거기서 다시 시작한다.
        resume = store.get_meta(f"resume:{sub}")
        if latest is not None and resume:
            after = max(floor, min(after, int(resume)))
        before: Optional[int] = None
        for page in range(pages):
            if page == 0 and first_page is not None:
                data = first_page
            else:
                data = fetch(sub, after, before)
                store_page(data)
            items = [x for x in data.get("data") or [] if isinstance(x, dict)]
            if len(items) < page_limit or page == pages - 1:
                # 끝까지 받았거나, 상한 페이지까지 **저장에 성공했으면** 백필 완료로 보고 증분으로
                # 전환한다(남은 과거는 포기 — 매 주기 재백필 방지). 상한 페이지 요청이 실패하면
                # 여기 오지 않으므로 다음 주기에 백필을 다시 한다.
                if not backfilled:
                    store.set_meta(f"backfilled:{sub}", str(now))
                break
            times = [int(x["created_utc"]) for x in items
                     if isinstance(x.get("created_utc"), (int, float))]
            if not times:
                break
            oldest = min(times)
            if before is not None and oldest >= before:
                break  # 진전 없음 — 무한 루프 방지
            before = oldest
            if backfilled and not resume:
                resume = str(after)
                store.set_meta(f"resume:{sub}", resume)
        if resume:
            store.set_meta(f"resume:{sub}", "")

    def collect_ticker_sub(ticker: str, cand: str, alias: bool) -> None:
        st = store.sub_status(ticker, cand)
        # status: 'ok' 연결 / 'none' 없음·무관(7일 뒤 재확인) / 'error' 탐색 실패(1일 뒤 재시도)
        if st is not None and st[0] == "ok":
            collect_sub(st[1], ticker_max_pages)
            return
        if st is not None and now - st[2] < (RETRY_ERROR_SECONDS if st[0] == "error" else RECHECK_SECONDS):
            return  # 최근에 '없음'/'실패'로 판정 — 재확인 전까지 건너뜀
        try:
            data = fetch(cand, floor, None)  # 탐색: 첫 페이지로 실존·관련성 판정
        except reddit.RateLimited:
            raise
        except reddit.ArchiveError:
            store.set_sub_status(ticker, cand, cand, "error", now)
            raise
        posts = reddit.parse_posts(data)
        if not _qualifies(ticker, posts, alias):
            store.set_sub_status(ticker, cand, cand, "none", now)
            return
        canonical = posts[0]["subreddit"]  # Arctic Shift 는 대소문자 무시 → 실제 표기로 저장
        store_page(data)
        store.set_sub_status(ticker, cand, canonical, "ok", now)
        log.info("종목 서브레딧 연결: %s → r/%s", ticker, canonical)
        collect_sub(canonical, ticker_max_pages, first_page=data)

    subreddits = list(subreddits)
    base = {s.lower() for s in subreddits}
    jobs: list[tuple[str, Callable[[], None]]] = [
        (sub, (lambda sub=sub: collect_sub(sub, max_pages))) for sub in subreddits
    ]
    seen = set(base)
    picked = store.wanted(since=now - wanted_days * 86400, limit=wanted_limit)
    store.mark_processed(picked, now)  # 다음 주기엔 오래 밀린 티커가 먼저 온다(순환)
    for ticker in picked:
        for cand, alias in _candidates(ticker):
            if cand.lower() in seen:
                continue
            seen.add(cand.lower())
            jobs.append((cand, (lambda t=ticker, c=cand, a=alias: collect_ticker_sub(t, c, a))))

    rate_limited = False
    answered = 0  # 응답한 기본 서브레딧 수
    ticker_errors: list[str] = []
    for i, (name, job) in enumerate(jobs):
        if i == len(subreddits) and errors and not answered:
            break  # 원천이 통째로 멈춤 — 종목 서브레딧까지 두드려 '탐색 실패'(1일 대기)로 적지 않는다
        # 종목 서브레딧 실패는 기본 6곳 수집의 성공 여부(last_success)에 넣지 않는다
        errs = errors if i < len(subreddits) else ticker_errors
        try:
            job()
            answered += i < len(subreddits)
        except reddit.RateLimited as exc:
            log.warning("arctic shift 429 on r/%s (reset=%s) — 이번 주기 중단", name, exc.reset)
            errs.append(name)
            rate_limited = True
            break
        except reddit.ArchiveError as exc:
            log.warning("r/%s 수집 실패: %s", name, exc)
            errs.append(name)

    saved = state["saved"]
    purged = store.purge(retention_days=retention_days, now=now)
    if not errors:
        store.set_meta("last_success", str(now))
    store.set_meta("last_attempt", str(now))
    log.info("수집 완료: 저장 %d, 정리 %d, 실패 %s", saved, purged, errors or "없음")
    return {"saved": saved, "purged": purged, "errors": errors, "ticker_errors": ticker_errors,
            "rate_limited": rate_limited, "all_failed": bool(errors) and not answered}


def run_forever(
    store: Store,
    subreddits: Iterable[str] = reddit.SUBREDDITS,
    period: float = 600,
    collect: Callable[..., dict] = collect_once,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    """period 초마다 collect 실행. 예외가 나도 루프는 계속된다.

    기본 서브레딧이 모두 실패한 주기가 이어지면 대기를 두 배씩 최대 MAX_WAIT 까지 늘리고,
    하나라도 응답하면 period 로 돌아간다.
    """
    subreddits = list(subreddits)
    wait = period
    down = False
    while True:
        started = time.monotonic()
        try:
            failed = bool((collect(store, subreddits) or {}).get("all_failed"))
        except Exception:  # noqa: BLE001 — 수집기는 절대 죽지 않는다
            log.exception("수집 주기 예외")
            failed = False  # 우리 쪽 오류 — 원천이 멈춘 것이 아니다
        wait = min(wait * 2, max(MAX_WAIT, period)) if failed and down else period
        down = failed
        if wait > period:
            log.warning("원천이 계속 응답하지 않음 — 다음 시도까지 %d분", wait // 60)
        sleep(max(1.0, wait - (time.monotonic() - started)))
