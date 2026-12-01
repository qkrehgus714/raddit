"""_throttle 이 동시 요청을 _MIN_INTERVAL 간격으로 직렬화하는지 (감사 A-3)."""
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import reddit  # noqa: E402


def test_concurrent_requests_are_spaced(monkeypatch):
    interval = 0.3
    monkeypatch.setattr(reddit, "_MIN_INTERVAL", interval)
    monkeypatch.setattr(reddit, "_last_req", 0.0)

    released: list[float] = []
    lock = threading.Lock()

    def worker():
        reddit._throttle()
        with lock:
            released.append(time.monotonic())

    threads = []
    for _ in range(4):
        t = threading.Thread(target=worker)
        threads.append(t)
        t.start()
        time.sleep(0.01)  # 거의 동시에 도착
    for t in threads:
        t.join()

    released.sort()
    gaps = [b - a for a, b in zip(released, released[1:])]
    # OS 타이머 해상도(Windows ~15ms) 지터만 허용 — 버그 시 간격은 ~0.01초
    assert all(g >= interval - 0.05 for g in gaps), gaps
