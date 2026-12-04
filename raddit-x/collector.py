"""X(트위터) $TICKER 언급 수집기 — 이 PC(가정용 IP) 전용 시험판.

수집용 부계정으로 로그인된 **전용** Playwright 프로필을 재사용해 사람 속도로 검색 화면을 읽는다.
계정 정보는 다루지 않는다: 로그인은 `login` 명령으로 띄운 창에서 오너가 직접 한다.

    python collector.py login          # 첫 1회: 창이 뜨면 부계정으로 직접 로그인 후 창 닫기
    python collector.py run            # 30분 주기 수집(멈춤 화면이 보이면 종료)
    python collector.py once           # 한 바퀴만
    python collector.py probe --ticker NVDA   # 화면 상태만 확인(저장 안 함)
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import random
import sys
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

import xparse
from store import DEFAULT_RETENTION_DAYS, Store

log = logging.getLogger("raddit-x")

APEWISDOM_URL = "https://apewisdom.io/api/v1.0/filter/all-stocks/page/1"
SEARCH_URL = "https://x.com/search?q={q}&src=typed_query&f=live"
LOGIN_URL = "https://x.com/i/flow/login"
SETTLE_TIMEOUT_S = 25


def data_dir() -> Path:
    """프로필·DB·로그 위치. 저장소 밖(%LOCALAPPDATA%\\raddit-x)."""
    env = os.environ.get("RADDIT_X_HOME")
    if env:
        return Path(env)
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".local" / "share")
    return Path(base) / "raddit-x"


def refuse_on_server() -> None:
    """AWS 등 서버에서 실행 금지(이 PC 전용)."""
    if sys.platform != "win32" and not os.environ.get("RADDIT_X_ALLOW_NON_WINDOWS"):
        raise SystemExit("raddit-x 는 오너 PC(Windows) 전용입니다. 서버에서 실행하지 마세요.")


@dataclass
class Config:
    top_n: int = 20
    screens: int = 2                    # 종목당 화면 수(1~2)
    wait_min: float = 20.0              # 종목 사이 무작위 대기(초)
    wait_max: float = 55.0
    period: int = 30 * 60               # 주기(초)
    retention_days: int = DEFAULT_RETENTION_DAYS
    headless: bool = False
    profile: Optional[Path] = None
    db: Optional[Path] = None

    def profile_dir(self) -> Path:
        return self.profile or data_dir() / "profile"

    def db_path(self) -> Path:
        return self.db or data_dir() / "x.db"


@dataclass
class TickerResult:
    ticker: str
    state: str
    seen: int = 0
    new: int = 0
    load_s: float = 0.0
    error: Optional[str] = None
    span_s: Optional[int] = None        # 화면에 보인 글의 (최신 - 최고) 작성 시각 차 = 덮은 시간 폭


@dataclass
class RoundResult:
    started: float
    tickers: list[TickerResult] = field(default_factory=list)
    stopped: Optional[str] = None       # 멈춘 사유(상태값) 또는 None
    elapsed_s: float = 0.0

    def summary(self) -> dict:
        return {
            "started": int(self.started),
            "elapsed_s": round(self.elapsed_s, 1),
            "tickers": len(self.tickers),
            "seen": sum(t.seen for t in self.tickers),
            "new": sum(t.new for t in self.tickers),
            "states": {s: sum(1 for t in self.tickers if t.state == s)
                       for s in sorted({t.state for t in self.tickers})},
            "stopped": self.stopped,
        }


def top_tickers(n: int, fetch: Callable[[str], bytes] | None = None) -> list[str]:
    """ApeWisdom 언급 상위 n 종목."""
    if fetch is None:
        def fetch(url: str) -> bytes:
            req = urllib.request.Request(url, headers={"User-Agent": "raddit-x/0.1"})
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.read()
    data = json.loads(fetch(APEWISDOM_URL))
    out: list[str] = []
    for row in data.get("results", []):
        t = str(row.get("ticker", "")).upper().strip()
        if t and t not in out:
            out.append(t)
        if len(out) >= n:
            break
    return out


def search_url(ticker: str) -> str:
    return SEARCH_URL.format(q=urllib.parse.quote(f"${ticker}"))


# ---- 브라우저 ---------------------------------------------------------------

def open_context(cfg: Config, headless: Optional[bool] = None):
    """전용 영구 프로필로 Chromium 을 띄운다. 오너의 일반 Chrome 프로필은 쓰지 않는다."""
    from playwright.sync_api import sync_playwright

    prof = cfg.profile_dir()
    prof.mkdir(parents=True, exist_ok=True)
    pw = sync_playwright().start()
    ctx = pw.chromium.launch_persistent_context(
        user_data_dir=str(prof),
        headless=cfg.headless if headless is None else headless,
        viewport={"width": 1280, "height": 900},
        locale="en-US",
        args=["--disable-blink-features=AutomationControlled"],
    )
    return pw, ctx


def read_screen(page) -> tuple[str, list[dict], str]:
    """(상태, 원시 글 목록, 본문 앞부분)."""
    raws = page.evaluate(xparse.EXTRACT_JS)
    try:
        body = page.inner_text("body", timeout=3000)
    except Exception:
        body = ""
    return xparse.classify(page.url, body, len(raws)), raws, body[:300]


def scan_ticker(page, ticker: str, screens: int) -> tuple[TickerResult, list[dict]]:
    t0 = time.monotonic()
    res = TickerResult(ticker=ticker, state=xparse.UNKNOWN)
    try:
        page.goto(search_url(ticker), wait_until="domcontentloaded", timeout=30000)
        # SPA 라 첫 화면은 비어 있다. 글·로그인 벽·오류 등 판정 가능한 화면이 될 때까지 기다린다.
        deadline = time.monotonic() + SETTLE_TIMEOUT_S
        while time.monotonic() < deadline:
            state, _, _ = read_screen(page)
            if state != xparse.UNKNOWN:
                break
            page.wait_for_timeout(1000)
        if state == xparse.OK:
            page.wait_for_timeout(1500)  # 첫 글 뒤로 나머지가 그려질 시간
        res.load_s = time.monotonic() - t0
        tweets: dict[str, dict] = {}
        for i in range(max(1, screens)):
            state, raws, snippet = read_screen(page)
            res.state = state
            if state != xparse.OK:
                if state != xparse.EMPTY:
                    res.error = snippet.replace("\n", " ")[:200]
                break
            for r in raws:
                n = xparse.normalize(r)
                if n:
                    tweets[n["id"]] = n
            if i + 1 < screens:
                page.mouse.wheel(0, random.randint(700, 1000))
                page.wait_for_timeout(random.randint(1800, 3500))
        res.seen = len(tweets)
        if len(tweets) >= 2:
            ts = [t["created_at"] for t in tweets.values()]
            res.span_s = max(ts) - min(ts)
        return res, list(tweets.values())
    except Exception as e:  # 네트워크·타임아웃
        res.state = xparse.ERROR
        res.error = f"{type(e).__name__}: {e}"[:200]
        res.load_s = time.monotonic() - t0
        return res, []


def run_round(page, store: Store, cfg: Config, tickers: list[str],
              sleep: Callable[[float], None] = time.sleep) -> RoundResult:
    rr = RoundResult(started=time.time())
    t0 = time.monotonic()
    consecutive_errors = 0
    for idx, ticker in enumerate(tickers):
        res, tweets = scan_ticker(page, ticker, cfg.screens)
        if tweets:
            res.new = store.upsert(tweets, ticker)
        rr.tickers.append(res)
        log.info("%-6s %-14s seen=%-3d new=%-3d load=%.1fs%s", ticker, res.state, res.seen, res.new,
                 res.load_s, f" | {res.error}" if res.error else "")
        if res.state in xparse.STOP_STATES:
            rr.stopped = res.state
            store.log_event("stop", ticker, f"{res.state}: {res.error or ''} url={page.url}")
            break
        if res.state in (xparse.ERROR, xparse.UNKNOWN):
            store.log_event(res.state, ticker, res.error)
            consecutive_errors += 1
            # 오류 화면이 연달아 나오면 숨은 속도 제한으로 보고 멈춘다.
            if consecutive_errors >= 2:
                rr.stopped = "repeated_errors"
                store.log_event("stop", ticker, "연속 오류 2회")
                break
        else:
            consecutive_errors = 0
        if idx + 1 < len(tickers):
            sleep(random.uniform(cfg.wait_min, cfg.wait_max))
    rr.elapsed_s = time.monotonic() - t0
    store.purge(cfg.retention_days)
    store.log_event("round", None, json.dumps(rr.summary()))
    return rr


def run(cfg: Config, rounds: Optional[int] = None,
        on_round: Optional[Callable[[RoundResult], None]] = None) -> int:
    """rounds 번(없으면 무한) 돈다. 멈춤 화면을 만나면 1 을 돌려준다."""
    store = Store(str(cfg.db_path()))
    store.init()
    pw, ctx = open_context(cfg)
    try:
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        done = 0
        while rounds is None or done < rounds:
            try:
                tickers = top_tickers(cfg.top_n)
            except Exception as e:
                log.warning("ApeWisdom 실패: %s", e)
                store.log_event("apewisdom_error", None, str(e)[:200])
                tickers = []
            rr = run_round(page, store, cfg, tickers) if tickers else RoundResult(started=time.time())
            done += 1
            log.info("round %d: %s", done, json.dumps(rr.summary(), ensure_ascii=False))
            if on_round:
                on_round(rr)
            if rr.stopped:
                log.error("멈춤: %s - 브라우저에서 화면을 확인하세요. events 테이블에 기록됨.", rr.stopped)
                return 1
            if rounds is not None and done >= rounds:
                break
            wait = max(0.0, cfg.period - rr.elapsed_s)
            log.info("다음 바퀴까지 %.0f초 대기", wait)
            time.sleep(wait)
        return 0
    finally:
        ctx.close()
        pw.stop()


def login(cfg: Config) -> None:
    """창을 띄워 오너가 직접 부계정으로 로그인하게 한다. 창을 닫으면 끝."""
    pw, ctx = open_context(cfg, headless=False)
    try:
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        page.goto(LOGIN_URL)
        print(f"프로필: {cfg.profile_dir()}")
        print("열린 창에서 수집용 부계정으로 직접 로그인하세요. 끝나면 창을 닫으면 됩니다.")
        while ctx.pages:
            try:
                ctx.pages[0].wait_for_event("close", timeout=0)
            except Exception:
                break
    finally:
        try:
            ctx.close()
        except Exception:
            pass
        pw.stop()


def probe(cfg: Config, ticker: str) -> dict:
    """검색 화면 하나를 열어 상태만 본다(저장 안 함)."""
    pw, ctx = open_context(cfg)
    try:
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        res, tweets = scan_ticker(page, ticker, 1)
        out = {"ticker": ticker, "state": res.state, "url": page.url, "seen": res.seen,
               "load_s": round(res.load_s, 1), "snippet": res.error,
               "sample": tweets[:2]}
        shot = data_dir() / f"probe-{ticker}.png"
        shot.parent.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(shot))
        out["screenshot"] = str(shot)
        return out
    finally:
        ctx.close()
        pw.stop()


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="raddit X 언급 수집기(이 PC 전용)")
    p.add_argument("cmd", choices=["login", "run", "once", "probe"])
    p.add_argument("--ticker", default="NVDA", help="probe 대상")
    p.add_argument("--top", type=int, default=20)
    p.add_argument("--screens", type=int, default=2, choices=[1, 2])
    p.add_argument("--period", type=int, default=30 * 60, help="주기(초, 최소 600)")
    p.add_argument("--headless", action="store_true")
    p.add_argument("--profile", type=Path, help="전용 프로필 폴더(기본 %%LOCALAPPDATA%%\\raddit-x\\profile)")
    p.add_argument("--db", type=Path)
    return p


def config_from_args(a) -> Config:
    return Config(top_n=a.top, screens=a.screens, period=max(600, a.period), headless=a.headless,
                  profile=a.profile, db=a.db)


def setup_logging() -> None:
    d = data_dir()
    d.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
        handlers=[logging.StreamHandler(), logging.FileHandler(d / "collector.log", encoding="utf-8")],
    )


def main(argv: Optional[list[str]] = None) -> int:
    refuse_on_server()
    a = build_parser().parse_args(argv)
    cfg = config_from_args(a)
    setup_logging()
    if a.cmd == "login":
        login(cfg)
        return 0
    if a.cmd == "probe":
        print(json.dumps(probe(cfg, a.ticker.upper()), ensure_ascii=False, indent=2))
        return 0
    return run(cfg, rounds=1 if a.cmd == "once" else None)


if __name__ == "__main__":
    sys.exit(main())
