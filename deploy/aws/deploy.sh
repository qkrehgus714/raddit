#!/usr/bin/env bash
# 서버에서 실행. Actions 가 번들을 /tmp 에 올린 뒤 호출한다.
#   sudo /opt/raddit/deploy.sh <dev|prod> /tmp/raddit-<env>-<sha>.tgz
set -euo pipefail
ENV="${1:-}"; BUNDLE="${2:-}"
case "$ENV" in dev|prod) ;; *) echo "env must be dev|prod" >&2; exit 2 ;; esac
case "$BUNDLE" in /tmp/raddit-"$ENV"-*.tgz) ;; *) echo "bad bundle path" >&2; exit 2 ;; esac
[ -f "$BUNDLE" ] || { echo "bundle not found" >&2; exit 2; }

ROOT=/opt/raddit-$ENV
WEB_PORT=$(grep -E '^WEB_PORT=' /etc/raddit/$ENV.env | cut -d= -f2)
STAGE=$(mktemp -d)
REQ=""
# 어느 단계에서 끝나도 임시 파일을 남기지 않는다
trap 'rm -rf "$STAGE"; [ -z "$REQ" ] || rm -f "$REQ"' EXIT
tar -xzf "$BUNDLE" -C "$STAGE"

# reddit 의존성을 먼저 준비한다. pip 가 실패하면 아무것도 바꾸지 않고 끝나야 한다 — 웹을 먼저
# 바꿔 놓고 실패하면 재시작 전 옛 Node 가 새 dist 의 정적 파일을 서빙해 청크가 깨진다.
# pip 는 raddit 권한으로 돌린다. venv 는 raddit 소유라 root 로 venv/bin/pip 를 실행하면
# 서비스 계정이 고쳐 둔 코드가 root 로 돈다(감사 B-2). 패키지 설치 스크립트도 root 로 돌지 않는다.
if [ -d "$STAGE/reddit" ]; then
  REQ_SRC="$STAGE/reddit/requirements.txt"
  # 번들은 root 로 풀리므로 링크를 따라가 읽으면 root 전용 파일이 복사본으로 새어 나간다.
  if [ -L "$REQ_SRC" ] || [ ! -f "$REQ_SRC" ]; then
    echo "requirements.txt must be a regular file" >&2; exit 2
  fi
  REQ=$(mktemp)
  install -m 644 "$REQ_SRC" "$REQ"
  runuser -u raddit -- env HOME=/var/lib/raddit PIP_NO_CACHE_DIR=1 "$ROOT/venv/bin/pip" install -q -r "$REQ"
fi

# web: Actions 가 빌드·prune 한 dist + node_modules
if [ -d "$STAGE/web" ]; then
  rm -rf "$ROOT/web.prev"; [ -d "$ROOT/web" ] && mv "$ROOT/web" "$ROOT/web.prev"
  mv "$STAGE/web" "$ROOT/web"
fi
# reddit: 코드
if [ -d "$STAGE/reddit" ]; then
  rm -rf "$ROOT/reddit"; mv "$STAGE/reddit" "$ROOT/reddit"
fi
chown -R raddit:raddit "$ROOT/web" "$ROOT/reddit"
rm -rf "$STAGE" "$BUNDLE"

systemctl restart "raddit-reddit@$ENV" "raddit-web@$ENV"
for i in $(seq 1 30); do
  curl -fsS -o /dev/null "http://127.0.0.1:$WEB_PORT/" && { echo "web@$ENV healthy"; exit 0; }
  sleep 1
done
echo "web@$ENV did not become healthy" >&2
journalctl -u "raddit-web@$ENV" -n 40 --no-pager >&2
exit 1
