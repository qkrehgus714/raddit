"""deploy/aws/raddit-backfill@.{service,timer} 검사 (#199).

백필은 같은 서버(RAM 1GB)에서 웹·레딧 수집기와 함께 돈다. 넘쳐도 백필만 죽어야 하고(#170·#172),
하루 한 번 타이머로 돌며, 앞 실행이 끝나지 않았으면 겹쳐 돌지 않아야 한다.
"""
from __future__ import annotations

import re
from pathlib import Path

AWS = Path(__file__).resolve().parents[2] / "deploy" / "aws"


def _directives(name: str) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for line in (AWS / name).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith(("#", "[")):
            continue
        key, _, value = line.partition("=")
        out.setdefault(key, []).append(value)
    return out


def _mib(value: str) -> int:
    m = re.fullmatch(r"(\d+)([MG])", value)
    assert m, f"M/G 단위 크기 필요: {value!r}"
    return int(m.group(1)) * (1024 if m.group(2) == "G" else 1)


def test_service_is_oneshot_low_priority_and_memory_capped():
    d = _directives("raddit-backfill@.service")
    assert d["Type"] == ["oneshot"]  # 타이머가 다시 불러도 도는 중이면 겹쳐 시작하지 않는다
    assert d["User"] == ["raddit"]
    assert "backfill.py" in d["ExecStart"][0]
    assert 0 < _mib(d["MemorySwapMax"][-1]) <= _mib(d["MemoryMax"][-1]) <= 160
    assert "MemoryHigh" not in d  # 스로틀로 멈춰 서지 않게(#172)
    assert int(d["Nice"][0]) >= 10
    assert d["TimeoutStartSec"] == ["infinity"]  # 첫 실행은 하루 가까이 걸린다


def test_timer_runs_daily_and_catches_up():
    d = _directives("raddit-backfill@.timer")
    assert d["OnCalendar"] and d["Persistent"] == ["true"]
    assert d["Unit"] == ["raddit-backfill@%i.service"]


def test_setup_installs_backfill_units():
    s = (AWS / "setup.sh").read_text(encoding="utf-8")
    assert "raddit-backfill@.service" in s and "raddit-backfill@.timer" in s
