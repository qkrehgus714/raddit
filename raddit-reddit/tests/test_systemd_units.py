"""deploy/aws/raddit-web@.service 메모리 상한 검사 (#170).

MemoryMax 는 RAM 만 막는다. 스왑 상한이 없으면 초과분이 스왑으로 끝없이 새 서버 전체가 버벅인다 —
실제로 prod 웹이 RAM 179MB + 스왑 522MB 까지 불었다. 반대로 스왑 상한을 두고 MemoryHigh 도 두면
스왑이 찬 뒤 커널이 프로세스를 죽이지 않고 스로틀로 멈춰 세운다(재시작 대신 먹통).
"""
from __future__ import annotations

import re
from pathlib import Path

UNIT = Path(__file__).resolve().parents[2] / "deploy" / "aws" / "raddit-web@.service"


def _directives() -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for line in UNIT.read_text(encoding="utf-8").splitlines():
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


def test_ram_and_swap_both_capped():
    d = _directives()
    assert _mib(d["MemoryMax"][-1]) > 0
    # 스왑 상한이 없으면 MemoryMax 가 실효가 없다
    assert 0 < _mib(d["MemorySwapMax"][-1]) <= _mib(d["MemoryMax"][-1])


def test_no_memory_high_so_overflow_restarts_instead_of_stalling():
    assert "MemoryHigh" not in _directives()
    assert _directives()["Restart"][-1] == "always"


def test_heap_cap_leaves_room_for_native_memory():
    d = _directives()
    heaps = [m.group(1) for v in d["Environment"] if (m := re.search(r"--max-old-space-size=(\d+)", v))]
    assert len(heaps) == 1, "웹 유닛에 --max-old-space-size 가 정확히 하나 필요"
    # 힙 밖(코드·스택·네이티브) 몫을 남긴다 — 힙이 다 차기 전에 cgroup 이 먼저 죽이지 않게
    assert int(heaps[0]) + 128 <= _mib(d["MemoryMax"][-1])
