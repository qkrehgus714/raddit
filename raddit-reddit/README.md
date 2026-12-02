# raddit-reddit

레딧 게시물 **RPC 마이크로서비스**. `raddit-astro`의 `/api/posts`가 호출한다.

## 왜 이렇게 생겼나

레딧은 2026-11부터 비로그인 RSS/JSON 접근을 막았다(서버·가정용 IP 모두 404/429, RSS 종료).
그래서 공개 레딧 아카이브 **[Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift)**에서
6개 서브레딧의 최신 글 목록을 주기적으로 받아 SQLite에 쌓고, 티커 조회는 DB에서만 처리한다.

```
[수집 스레드, 10분마다]                         [RPC]
 pennystocks·wallstreetbets·stocks·             GET /rpc/reddit-posts?ticker=GME
 investing·Shortsqueeze·smallstreetbets          → SQLite(최근 30일)에서 제목 티커 매칭
 sort=desc&limit=100 페이지 → SQLite upsert       → 최신순 {ticker, posts:[{title,url,subreddit,ts}]}
 30일 지난 글 정리
```

- **키워드 검색(`title=`/`query=`)은 쓰지 않는다.** 활발한 서브레딧에서는 대부분 422로 거절된다.
- 422는 짧게 2회 재시도, 429는 그 주기를 멈추고 다음 주기로 넘긴다. 요청 간격 3초, 식별 가능한 User-Agent.
- `[removed]`/`[deleted]`·`removed_by_category` 글은 저장하지 않는다. 마지막 글 시각에서 6시간 겹쳐 다시 받아,
  뒤늦게 제거된 글도 DB에서 지운다.
- RPC는 외부 호출 없이 DB만 읽는다(수 ms). 수집이 실패해도 마지막 데이터를 그대로 준다.
- 최초 실행 시 30일 백필(약 95페이지, 수 분)이 한 번 돈다.
- 점수·댓글 수는 저장하지 않는다(아카이브에서 약 36시간 동안 1/0이라 부정확).
- 리스크: Arctic Shift는 무료 개인 운영 서비스(SLA 없음)이고, 레딧의 2027-03 공개 API 종료 이후 수집이 끊길 수 있다.

## 엔드포인트

| Method | Path | 설명 |
|---|---|---|
| `GET` | `/healthz` | `{"status":"ok","collect","posts","last_success_age_s","last_attempt_age_s"}` |
| `GET` | `/rpc/reddit-posts?ticker=GME&limit=15` | `{"ticker","posts":[{title,url,subreddit,ts}]}` (계약 불변) |

티커 매칭: 제목에서 대문자 독립 토큰 또는 `$티커`만 인정한다(`GMENTS`·소문자 `gme`는 제외).

## 환경변수

| 이름 | 기본 | 설명 |
|---|---|---|
| `REDDIT_COLLECT` | 꺼짐 | `1`이면 수집 스레드 실행. 같은 서버의 dev/prod 중 수집할 환경만 켠다 |
| `REDDIT_DB_PATH` | `RADDIT_DB_PATH`와 같은 디렉터리의 `reddit.db`, 그것도 없으면 `./reddit.db` | SQLite 경로 (AWS: `/var/lib/raddit/<env>/reddit.db`) |
| `REDDIT_COLLECT_PERIOD` | `600` | 수집 주기(초, 최소 60) |
| `REDDIT_RETENTION_DAYS` | `30` | 보존 기간(일) |
| `RPC_KEY` | — | 설정 시 `X-RPC-Key` 헤더 일치 필요 |

비밀값은 없다.

## 로컬 실행·테스트

```bash
cd raddit-reddit
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
python -m pytest -q
REDDIT_COLLECT=1 REDDIT_DB_PATH=./reddit.db uvicorn app:app --port 8000
curl 'http://localhost:8000/rpc/reddit-posts?ticker=GME'
```

## 배포 (AWS Lightsail)

`deploy/aws` 참고. systemd `raddit-reddit@<env>`가 `/etc/raddit/<env>.env`를 읽는다.
수집할 환경의 env 파일에 `REDDIT_COLLECT=1`을 넣는다. DB 디렉터리 `/var/lib/raddit/<env>`는 `setup.sh`가 만든다.
