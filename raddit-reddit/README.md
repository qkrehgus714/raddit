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
- **원천이 멈췄는지는 `latest_post_ts`(가장 최근 글의 작성 시각)로 본다.** `last_success` 는 빈 응답에도 기록돼
  2026-12-18 중단을 나흘 가까이 가렸다. 이 값은 `meta.latest_post` 에 따로 남아 글이 30일 뒤 모두 지워져도 유지된다.
- 기본 6곳이 모두 실패하는 주기가 이어지면 대기를 10분 → 20분 → … → 최대 6시간으로 늘리고, 하나라도 응답하면
  10분으로 돌아가 멈췄던 구간을 이어 받는다. 이어 받다가 또 끊겨도 `meta.resume:<서브레딧>` 부터 다시 시작한다.
- 점수·댓글 수는 저장하지 않는다(아카이브에서 약 36시간 동안 1/0이라 부정확).
- 리스크: Arctic Shift는 무료 개인 운영 서비스(SLA 없음)이고, 레딧의 2027-03 공개 API 종료 이후 수집이 끊길 수 있다.

## 엔드포인트

| Method | Path | 설명 |
|---|---|---|
| `GET` | `/healthz` | `{"status":"ok","collect","posts","latest_post_ts","last_success_age_s","last_attempt_age_s"}` |
| `GET` | `/rpc/reddit-posts?ticker=GME&limit=15` | `{"ticker","posts":[{title,url,subreddit,ts}],"latest_post_ts"}` — `latest_post_ts` 는 지금까지 받은 가장 최근 글의 작성 시각(epoch 초, 없으면 null) |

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

## 언급 6개월 백필 (`backfill.py`, #199)

상세 가격 차트의 레딧 언급 선은 ApeWisdom 정시 스냅샷(`mention_snap`, 2026-12-04~)이라 그 이전이 비어 있다.
`backfill.py`가 언급 순위 상위 N 종목의 시간별 언급을 Arctic Shift에서 받아 같은 이력 DB에 쌓고,
웹(`mentionSeries.ts`)이 12-04 이전을 **"보관소 추정" 점선**(× 종목별 비율)으로 그린다.

```
[하루 1번, raddit-backfill@dev.timer]
 mention_snap 최근 7일 언급 합 상위 N(pool=top)
   + $5 미만 소형주 M(pool=small): 언급 이력에 나왔고 시세 이력에서 한 번이라도 $5 미만, 신호 많은 순 → 언급 합 순
     단어형(2글자·IT·OPEN·HERE…)은 세지 않음, BACKFILL_EXTRA 종목은 맨 앞
   → mention_backfill (종목·풀·방식·상태·비율·상관)
 받는 순서: 이어받기(집계) → 소형주 → 상위 → ready(겹침 끝만) → 원문 방식(종목당 9~13시간)은 맨 뒤
 종목마다 9개 서브레딧 × 글/댓글, 이력 시작 183일 전 ~ 보정 구간 28일 → mention_backfill_hour (실제 UTC 정시)
   보정 구간 = 이력 시작부터 28일. 그 뒤에 상위에 든 종목은 처음 잡힌 날부터 28일(사이 구간은 받지 않음)
 받은 창은 mention_backfill_chunk 에 기록 → 다음 실행은 건너뜀(재시작·멱등)
 겹침 구간: ApeWisdom 24시간 언급 vs 보관소 직전 24시간 합 → 비율(중앙값)·상관
   상관 ≥ 0.6 → ready(표시) · 미만 → excluded · 집계 비율 < 0.3 → 일반 단어 오탐, 원문 방식으로 다시
     (소형주는 원문으로 바꾸지 않고 excluded "일반 단어 소형주")
```

아카이브 함정(2026-12-09 시험 실측) — 코드가 처리한다:

- 집계 API에 정시가 아닌 `after`를 주면 **200 OK + 모든 버킷 0**이 온다 → 창은 UTC 자정 정렬, 합계 0 은 한 번 더 확인.
- wallstreetbets 댓글은 7일 창이 거의 늘 422 → 2일 창(실패 시 1일). 나머지는 28일 창(실패 시 7일 → 1일).
  그래도 실패한 청크는 종목 한 바퀴 뒤 2분 쉬고 한 번 더, 또 실패하면 `partial` 로 두고 다음 날 실행에서 받는다.
- 시간 버킷 라벨 = 실제 UTC − 베를린 오프셋(겨울 1h, 서머타임 2h) → 보정해서 저장.
- 집계 매칭은 대소문자·`$`를 무시한다 → 일반 단어 티커(NET·ON…)는 원문을 받아 대문자 독립 토큰 또는 `$티커`만 센다.
  오래된 WSB 댓글 원문은 `limit=100`이면 시간 초과 → 25건 페이지, 실패하면 1일 → 6시간 → 1시간 창.
  창 하나가 3,000건을 넘으면(IT·YOU·ET) 너무 흔한 단어로 보고 그 종목은 뺀다.

비용(2026-12-10 로컬 실측, 아카이브가 붐벼 422 가 잦던 날): 일반 티커는 종목당 요청 약 900회·약 1시간
(GME 888회·TSLA 822회 + 실패 청크 재시도 약 60회). 원문 방식(2글자·일반 단어 티커)은 하루·시간 창으로 쪼개
받아 종목당 5시간 이상(NET: WSB 댓글만 2시간). 상위 30(일반 25 + 원문 5, 그중 IT·YOU·ET 는 너무 흔해 곧 제외)
첫 실행 ≈ 1.5~2일 — 순위 순서라 상위 종목부터 차례로 표시된다. 그 뒤 하루 실행은 새로 오른 종목 전체와,
보정 구간(28일)이 다 찰 때까지 종목마다 마지막 창 다시 받기(시작은 그대로·끝만 늘어남 — 집계 종목은 약 18회,
원문 종목은 그 창의 일수 × 서브레딧·종류만큼)와, 남은 실패 청크뿐이다. 보정 구간이 다 찬 `ready` 종목은 0회.
자동 실행은 한 번이라도 등록된 종목을 모두 돈다 — 순위에서 빠진 `partial` 종목도 이어서 받기 위해서다.
저장은 종목당 수천 행(수백 KB). 메모리는 프로세스 약 30MB.

| 환경변수 | 기본 | 설명 |
|---|---|---|
| `RADDIT_DB_PATH` (`BACKFILL_DB_PATH`) | `./data/raddit.db` | `mention_snap`이 있는 이력 DB — 백필 테이블을 같은 파일에 만든다 |
| `BACKFILL_TOP` | `30` | 상위 몇 종목 |
| `BACKFILL_SMALL` | `70` | 더 받을 $5 미만 소형주 수(0 이면 안 받음) |
| `BACKFILL_EXTRA` | – | 소형주 풀 맨 앞에 넣을 종목(쉼표, 예: `BYND`) |
| `BACKFILL_INTERVAL` | `2.0` | 요청 간 최소 간격(초) |

```bash
python backfill.py                       # 상위 BACKFILL_TOP 종목
python backfill.py --tickers GME NET     # 지정 종목만(순위 갱신 없이)
python backfill.py --status              # 종목별 상태·비율·상관·받은 청크 수
python backfill.py --calibrate-only      # 요청 없이 partial·pending 종목의 잠정 비율·상관(돌고 있는 백필과 같이 써도 됨)
```

서버: `deploy/aws/raddit-backfill@.service`(oneshot, Nice 10, MemoryMax 128M) + `.timer`(매일 06:30 UTC).
유닛은 `setup.sh`가 설치하고, 이력 DB를 가진 환경(지금 dev)에서만 `systemctl enable --now raddit-backfill@dev.timer`.
이력 수집을 prod 로 넘길 때(`deploy/aws/env.example` 의 절차)는 백필 테이블 세 개도 복사하고 타이머를 prod 로 옮긴다.
