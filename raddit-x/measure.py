"""로그인 뒤 실측: 몇 바퀴 돌리고 수집량·지연·오류를 요약한다.

    python measure.py --rounds 3                 # 30분 주기로 3바퀴(약 1시간+)
    python measure.py --rounds 2 --period 900    # 15분 주기(최소 600초)
    python measure.py --top 5 --rounds 1         # 짧은 맛보기

요약은 화면에 찍고 %LOCALAPPDATA%\\raddit-x\\measure-<시각>.json 에도 남긴다.
"""
from __future__ import annotations

import argparse
import json
import statistics
import sqlite3
import sys
import time
from pathlib import Path

import collector


def _pct(xs: list[float], q: float) -> float | None:
    if not xs:
        return None
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(q * (len(xs) - 1) + 0.5))], 1)


def summarize(rounds: list[collector.RoundResult], db_path: str, since: int) -> dict:
    tick = [t for r in rounds for t in r.tickers]
    loads = [t.load_s for t in tick if t.state == "ok"]
    errors = [{"ticker": t.ticker, "state": t.state, "error": t.error}
              for t in tick if t.state not in ("ok", "empty")]
    # 신선도: 이번 실측에서 처음 본 글의 (첫 수집 시각 - 작성 시각)
    lags: list[float] = []
    per_ticker: dict[str, int] = {}
    with sqlite3.connect(db_path) as conn:
        for created, first_seen in conn.execute(
                "SELECT created_at, first_seen FROM tweets WHERE first_seen >= ?", (since,)):
            lags.append((first_seen - created) / 60)
        for ticker, n in conn.execute(
                "SELECT ticker, COUNT(*) FROM tweet_queries q JOIN tweets t ON t.id=q.tweet_id "
                "WHERE t.first_seen >= ? GROUP BY ticker ORDER BY 2 DESC", (since,)):
            per_ticker[ticker] = n
    return {
        "rounds": [r.summary() for r in rounds],
        "total_seen": sum(t.seen for t in tick),
        "total_new": sum(t.new for t in tick),
        "new_per_round_avg": round(sum(t.new for t in tick) / len(rounds), 1) if rounds else 0,
        "page_load_s": {"p50": _pct(loads, 0.5), "p90": _pct(loads, 0.9), "max": _pct(loads, 1.0)},
        "round_elapsed_s": [round(r.elapsed_s) for r in rounds],
        "freshness_min": {"p50": _pct(lags, 0.5), "p90": _pct(lags, 0.9),
                          "mean": round(statistics.fmean(lags), 1) if lags else None},
        "new_by_ticker": per_ticker,
        "errors": errors,
        "stopped": next((r.stopped for r in rounds if r.stopped), None),
    }


def main(argv=None) -> int:
    collector.refuse_on_server()
    p = argparse.ArgumentParser(description="raddit-x 실측")
    p.add_argument("--rounds", type=int, default=3)
    p.add_argument("--top", type=int, default=20)
    p.add_argument("--screens", type=int, default=2, choices=[1, 2])
    p.add_argument("--period", type=int, default=30 * 60)
    p.add_argument("--headless", action="store_true")
    p.add_argument("--db", type=Path)
    a = p.parse_args(argv)
    cfg = collector.Config(top_n=a.top, screens=a.screens, period=max(600, a.period),
                           headless=a.headless, db=a.db)
    collector.setup_logging()
    since = int(time.time())
    rounds: list[collector.RoundResult] = []
    code = collector.run(cfg, rounds=a.rounds, on_round=rounds.append)
    out = summarize(rounds, str(cfg.db_path()), since)
    text = json.dumps(out, ensure_ascii=False, indent=2)
    print(text)
    path = collector.data_dir() / time.strftime("measure-%Y%m%d-%H%M%S.json")
    path.write_text(text, encoding="utf-8")
    print(f"저장: {path}")
    return code


if __name__ == "__main__":
    sys.exit(main())
