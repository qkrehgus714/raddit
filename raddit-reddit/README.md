# raddit-reddit

레딧 게시물 **RPC 마이크로서비스**. `raddit-astro`의 `/api/posts`가 호출한다.

## 왜 이렇게 생겼나

레딧은 2026-11부터 비로그인 RSS/JSON 접근을 막았다(서버·가정용 IP 모두 404/429, RSS 종료).
그래서 공개 레딧 아카이브 **[Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift)**에서
6개 서브레딧(+조회된 종목의 전용 서브레딧)의 최신 글 목록을 주기적으로 받아 SQLite에 쌓고, 티커 조회는 DB에서만 처리한다.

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

### 종목 전용 서브레딧

일반 서브레딧 6곳에는 제목에 티커가 붙은 글이 거의 없는 종목이 있다(2026-12-07 실측: WSB의 GME 제목 글은
전부 운영진 삭제, IONQ 제목 글은 0건). 실제 글은 r/IonQ·r/GME·r/Superstonk 같은 종목 전용 서브레딧에 있고,
Arctic Shift의 제목 검색(`title=`)은 `subreddit` 없이는 거절된다. 그래서:

- RPC로 조회된 티커를 `wanted` 테이블에 기록한다(BRK.B 같은 점·하이픈 기호 포함). 기록이 실패해도 조회는 그대로 응답한다.
- 수집기는 최근 7일 안에 조회된 티커 중 **처리한 지 오래된 순으로 주기당 최대 40개**를 돈다(순환 — 조회가 몰려도 앞선 티커가 굶지 않음).
- 티커마다 후보 서브레딧 `<TICKER>`·`<TICKER>_Stock`과 별칭(GME→Superstonk, AMC→amcstock)을
  첫 페이지로 탐색해, 글이 3건 이상이고 제목의 10% 이상이 티커를 언급하면 연결한다(r/CAT 같은 무관 서브레딧 배제).
  이름 기반 후보는 3글자 이상·영숫자·일반 단어 아님(`COMMON_WORD_TICKERS`)일 때만 — r/AI·r/OPEN 같은 일반 커뮤니티를 막는다.
  별칭은 글이 있으면 연결한다.
- 연결된 서브레딧은 최신 500건까지 백필한 뒤 일반 서브레딧과 같은 방식으로 증분 수집한다.
  증분도 주기당 5페이지(500건)까지라, 장시간 중단 뒤 그 이상 쌓인 오래된 글은 건너뛴다(근거 게시물 표시용이라 감수).
- 연결 안 됨은 7일, 탐색 요청 실패는 1일 뒤 다시 확인한다. 종목 서브레딧 실패는 `last_success`에 영향을 주지 않는다.
- **수집·재확인은 그 티커가 최근 7일 안에 조회됐을 때만** 일어난다. 7일 동안 조회가 없으면 연결된 서브레딧도
  증분 수집에서 빠진다(연결 상태와 이미 쌓인 글은 남아 조회에는 계속 나온다). 다시 조회되면 이어서 수집한다.
- 조회 시 연결된 서브레딧의 글은 제목에 티커가 없어도 그 종목 글로 돌려준다.
- 처음 조회된 종목은 **기본 설정에서** 다음 수집 주기(600초) 뒤부터 글이 쌓인다. 다만 아래 경우 더 늦어진다:
  `REDDIT_COLLECT_PERIOD`를 바꾼 경우, 한 주기가 주기보다 길어진 경우, 기본 6곳 수집 중 429로 주기가 중단된 경우,
  조회 티커가 40개를 넘어 순환 차례를 기다리는 경우, 웹 `/api/posts`가 빈 결과를 최대 10분 캐시한 경우.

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
