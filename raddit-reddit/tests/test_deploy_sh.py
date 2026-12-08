"""deploy/aws/deploy.sh 동작 검사 — 서버 경로를 임시 디렉터리로 바꾼 사본을 가짜 명령으로 돌린다.

root 전용 명령(runuser·systemctl·chown)과 헬스 체크(curl)는 PATH 앞의 가짜 스크립트로 대신한다.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import tarfile
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "deploy" / "aws" / "deploy.sh"
BASH = shutil.which("bash")

pytestmark = pytest.mark.skipif(BASH is None or os.name == "nt", reason="bash 필요(리눅스 CI)")


def _stub(bin_dir: Path, name: str, body: str) -> None:
    p = bin_dir / name
    p.write_text("#!/usr/bin/env bash\n" + body + "\n")
    p.chmod(0o755)


def _setup(tmp: Path, *, pip_fails: bool = False, req_symlink: bool = False):
    root = tmp / "opt-dev"
    (root / "venv" / "bin").mkdir(parents=True)
    (root / "web").mkdir()
    (root / "web" / "OLD").write_text("old")
    (root / "reddit").mkdir()
    (root / "reddit" / "OLD").write_text("old")
    pip_log = tmp / "pip.log"
    _stub(root / "venv" / "bin", "pip",
          f'cat "${{@: -1}}" >> "{pip_log}"; ' + ("exit 1" if pip_fails else "exit 0"))
    etc = tmp / "etc"
    etc.mkdir()
    (etc / "dev.env").write_text("WEB_PORT=4321\n")
    bin_dir = tmp / "bin"
    bin_dir.mkdir()
    _stub(bin_dir, "runuser", 'while [ "$1" != "--" ]; do shift; done; shift; exec "$@"')
    for name in ("systemctl", "chown", "journalctl", "curl"):
        _stub(bin_dir, name, "exit 0")

    src = tmp / "bundle-src"
    (src / "web").mkdir(parents=True)
    (src / "web" / "NEW").write_text("new")
    (src / "reddit").mkdir()
    (src / "reddit" / "NEW").write_text("new")
    secret = tmp / "secret.txt"
    secret.write_text("TOP-SECRET")
    if req_symlink:
        (src / "reddit" / "requirements.txt").symlink_to(secret)
    else:
        (src / "reddit" / "requirements.txt").write_text("fastapi\n")
    tmpdir = tmp / "tmp"
    tmpdir.mkdir()
    bundle = tmpdir / "raddit-dev-abc.tgz"
    with tarfile.open(bundle, "w:gz") as tf:
        tf.add(src / "web", arcname="web")
        tf.add(src / "reddit", arcname="reddit")

    script = SCRIPT.read_text()
    script = (script.replace("/opt/raddit-$ENV", str(root).replace("opt-dev", "opt-$ENV"))
                    .replace("/etc/raddit/", f"{etc}/")
                    .replace("/tmp/raddit-", f"{tmpdir}/raddit-"))
    test_script = tmp / "deploy.sh"
    test_script.write_text(script)
    env = {**os.environ, "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}", "TMPDIR": str(tmpdir)}
    return root, bundle, test_script, env, pip_log


def _run(script: Path, bundle: Path, env: dict) -> subprocess.CompletedProcess:
    return subprocess.run([BASH, str(script), "dev", str(bundle)], env=env,
                          capture_output=True, text=True, timeout=60)


def test_success_swaps_web_and_reddit_after_pip(tmp_path):
    root, bundle, script, env, pip_log = _setup(tmp_path)
    r = _run(script, bundle, env)
    assert r.returncode == 0, r.stderr
    assert (root / "web" / "NEW").exists() and (root / "web.prev" / "OLD").exists()
    assert (root / "reddit" / "NEW").exists()
    assert pip_log.read_text() == "fastapi\n"
    assert not bundle.exists()
    assert not any(p.name.startswith("tmp.") for p in (tmp_path / "tmp").iterdir())  # 임시 파일 정리


def test_pip_failure_leaves_running_web_untouched(tmp_path):
    root, bundle, script, env, _ = _setup(tmp_path, pip_fails=True)
    r = _run(script, bundle, env)
    assert r.returncode != 0
    assert (root / "web" / "OLD").exists() and not (root / "web" / "NEW").exists()
    assert (root / "reddit" / "OLD").exists()
    assert not (root / "web.prev").exists()
    assert not any(p.name.startswith("tmp.") for p in (tmp_path / "tmp").iterdir())


def test_symlinked_requirements_is_rejected_without_reading(tmp_path):
    root, bundle, script, env, pip_log = _setup(tmp_path, req_symlink=True)
    r = _run(script, bundle, env)
    assert r.returncode == 2
    assert "regular file" in r.stderr
    assert not pip_log.exists()  # 링크 대상을 읽어 pip 에 넘기지 않았다
    assert (root / "web" / "OLD").exists()
    assert not any(p.name.startswith("tmp.") for p in (tmp_path / "tmp").iterdir())
