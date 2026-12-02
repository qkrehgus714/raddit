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
DEFAULT_MAX_PAGES = 60  # 서브레딧당 주기별 상한 (wsb 30일 백필 ≈ 46페이지)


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
) -> dict:
    now = int(now if now is not None else time.time())
    floor = now - retention_days * 86400
    errors: list[str] = []
    rate_limited = False
    saved = 0
    first_request = True

    for sub in subreddits:
        # 백필이 한 번 끝까지 돈 서브레딧만 증분으로 받는다. 도중에 끊긴(재배포 등)
        # 백필은 최신 글만 남기므로 latest 기준으로 이어 받으면 과거 구간이 빠진다.
        backfilled = store.get_meta(f"backfilled:{sub}") is not None
        latest = store.latest_created(sub) if backfilled else None
        after = floor if latest is None else max(floor, latest - overlap)
        before: Optional[int] = None
        try:
            for page in range(max_pages):
                if page == max_pages - 1 and not backfilled:
                    # 상한에 닿으면 남은 과거는 포기하고 증분으로 전환 (매 주기 재백필 방지)
                    store.set_meta(f"backfilled:{sub}", str(now))
                if not first_request:
                    sleep(interval)
                first_request = False
                data = fetch_page(sub, after=after, before=before, limit=page_limit)
                items = [x for x in data.get("data") or [] if isinstance(x, dict)]
                saved += store.upsert(reddit.parse_posts(data), fetched_at=now)
                store.delete_ids(reddit.removed_ids(data))
                if len(items) < page_limit:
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
        except reddit.RateLimited as exc:
            log.warning("arctic shift 429 on r/%s (reset=%s) — 이번 주기 중단", sub, exc.reset)
            errors.append(sub)
            rate_limited = True
            break
        except reddit.ArchiveError as exc:
            log.warning("r/%s 수집 실패: %s", sub, exc)
            errors.append(sub)

    purged = store.purge(retention_days=retention_days, now=now)
    if not errors:
        store.set_meta("last_success", str(now))
    store.set_meta("last_attempt", str(now))
    log.info("수집 완료: 저장 %d, 정리 %d, 실패 %s", saved, purged, errors or "없음")
    return {"saved": saved, "purged": purged, "errors": errors, "rate_limited": rate_limited}


def run_forever(
    store: Store,
    subreddits: Iterable[str] = reddit.SUBREDDITS,
    period: float = 600,
    collect: Callable[..., dict] = collect_once,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    """period 초마다 collect 실행. 예외가 나도 루프는 계속된다."""
    subreddits = list(subreddits)
    while True:
        started = time.monotonic()
        try:
            collect(store, subreddits)
        except Exception:  # noqa: BLE001 — 수집기는 절대 죽지 않는다
            log.exception("수집 주기 예외")
        sleep(max(1.0, period - (time.monotonic() - started)))
