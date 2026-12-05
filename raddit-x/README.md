# raddit-x (시험판)

X(트위터) `$TICKER` 언급 수집기. 유료 API 대신 **수집용 X 부계정 + 오너 PC(가정용 IP)의 브라우저 자동화**로 돈다.

> **이 PC 전용.** AWS 등 서버에서 돌리지 않는다(Windows가 아니면 실행을 거부한다).
> 계정 정보(아이디·비밀번호·쿠키 값)는 코드·로그·커밋 어디에도 들어가지 않는다. 로그인은 오너가 창에서 직접 한다.

## 동작

```
[30분마다]
 ApeWisdom 언급 상위 20종목
  → 종목마다 x.com/search?q=$TICKER&f=live 를 열어 최신 글 1~2화면 읽기
  → 종목 사이 20~55초 무작위 대기
  → SQLite upsert(글 id 기준 중복 제거), 30일 지난 글 정리
 로그인 요구·속도 제한·계정 잠금 화면 → 즉시 멈추고 events 테이블·로그에 기록, 종료 코드 1
 오류/빈 화면이 2종목 연속 → 숨은 속도 제한으로 보고 멈춤
```

한 바퀴 ≈ 20종목 × (로딩 수 초 + 대기 20~55초) ≈ 12~20분.

저장 항목(`tweets`): 글 id, 작성 시각(UTC epoch), 작성자 핸들, 본문, 캐시태그 목록(JSON), 좋아요·리포스트 수(화면에 보이면, 아니면 NULL),
처음/마지막으로 본 시각. 어떤 검색어에서 봤는지는 `tweet_queries(tweet_id, ticker)`, 멈춤·오류·라운드 요약은 `events`.

| 파일 | 역할 |
|---|---|
| `xparse.py` | DOM에서 긁은 문자열 → 저장용 dict, 화면 상태 판정(순수 함수) |
| `store.py` | SQLite 저장·중복 제거·30일 보존 |
| `collector.py` | Playwright 전용 프로필, `login` / `run` / `once` / `probe` |
| `measure.py` | 몇 바퀴 돌리고 수집량·지연·오류 요약 |

## 파일 위치 (전부 저장소 밖)

`%LOCALAPPDATA%\raddit-x\` (환경변수 `RADDIT_X_HOME`으로 변경 가능)

- `profile\` — **수집 전용** Chromium 프로필(부계정 세션). 오너의 일반 Chrome 프로필과 무관하다.
- `x.db` — SQLite
- `collector.log`, `measure-*.json`, `probe-*.png`

## 설치 (1회)

PowerShell, 저장소 루트에서:

```powershell
cd raddit-x
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements-dev.txt
.\.venv\Scripts\python -m playwright install chromium
.\.venv\Scripts\python -m pytest -q
```

## 첫 로그인 (1회, 오너가 직접)

```powershell
.\.venv\Scripts\python collector.py login
```

1. 전용 프로필로 Chromium 창이 뜨고 X 로그인 화면이 열린다.
2. 그 창에서 **수집용 부계정**으로 직접 로그인한다(2단계 인증 포함).
3. 홈 타임라인이 보이면 창을 닫는다. 세션은 `profile\`에 남아 이후 실행에서 재사용된다.

세션이 풀리면(수집이 `login_required`로 멈추면) 같은 명령으로 다시 로그인한다.

확인:

```powershell
.\.venv\Scripts\python collector.py probe --ticker NVDA   # state 가 "ok" 이고 sample 에 글이 보이면 정상
```

## 실행

```powershell
.\.venv\Scripts\python collector.py once     # 한 바퀴
.\.venv\Scripts\python collector.py run      # 30분 주기 계속(Ctrl+C 로 종료)
```

옵션: `--top 20`, `--screens 1|2`, `--period 1800`(초, 최소 600), `--db <경로>`, `--profile <경로>`.

- **창이 뜬 상태(headed)로 돈다.** 2026-12-04 확인 결과 headless Chromium에는 X가 빈 화면만 준다. `--headless`는 있지만 기본으로 쓰지 않는다.
- 수집 중에는 그 창을 건드리지 않는다(최소화는 괜찮다).

## 실측 (로그인 뒤)

```powershell
.\.venv\Scripts\python measure.py --top 5 --rounds 1      # 맛보기(약 3~5분)
.\.venv\Scripts\python measure.py --rounds 3              # 본 실측: 30분 주기 3바퀴(약 1시간+)
```

끝나면 요약 JSON을 출력하고 `%LOCALAPPDATA%\raddit-x\measure-<시각>.json`에 저장한다.

| 키 | 뜻 |
|---|---|
| `total_seen` / `total_new` / `new_per_round_avg` | 화면에서 본 글 수 / 새로 저장된 글 수 / 바퀴당 새 글 |
| `page_load_s` | 검색 화면이 글을 그릴 때까지 걸린 시간 p50/p90/max |
| `round_elapsed_s` | 바퀴별 소요 시간 |
| `freshness_min` | 새 글의 (처음 수집 시각 − 작성 시각), 분. 30분 주기에서 얼마나 늦게 잡는지 |
| `new_by_ticker` | 종목별 새 글 수 |
| `errors` / `stopped` | ok·empty 외 상태 목록 / 멈춘 사유 |

멈추면 `events` 테이블과 `collector.log`를 보고, 브라우저 창에서 실제 화면을 확인한 뒤 재개 여부를 정한다.

## 테스트

```powershell
.\.venv\Scripts\python -m pytest -q
```

파싱(캐시태그·카운트·광고 제외·리포스트 원작자), 화면 판정(실측한 비로그인 화면 포함), 저장(중복·카운트 보존·30일 정리),
라운드 멈춤 규칙, 실측 요약을 다룬다. 브라우저·X 접속은 테스트에서 하지 않는다.

## 비로그인 화면 (2026-12-04 확인)

로그인 없이 `x.com/search?q=%24NVDA&f=live`를 열면:

- headed: `https://x.com/i/jf/onboarding/web?redirect_after_login=...&mode=login`으로 이동, "Continue with phone / Google / Apple, Email or username" 화면 → `login_required`로 판정, 첫 종목에서 멈춤.
- headless: 25초 동안 빈 화면 → `unknown`.

## 한계·리스크

- X 마크업(`data-testid`)이 바뀌면 파싱이 깨진다. 그때 `xparse.EXTRACT_JS`만 고치면 된다.
- 부계정은 자동화 탐지로 잠길 수 있다. 사람 속도·소량을 유지하고, 잠금 화면이 보이면 바로 멈춘다.
- **표본이지 전수가 아니다.** 종목당 2화면(약 9글)은 장중 대형주에서 최근 1~2분만 덮는다(30분 주기 대비 약 5%).
  언급량은 글 수가 아니라 `글 수 / 덮은 시간 폭`(span)으로 추정해야 한다.
- 소형·모호 티커($IT, $ET, $AM, $YOU, $DTE, $SOXL)는 홍보 스팸("If you hold the following stocks… follow @…", WhatsApp 등)이 70~100%다.

## 실측 결과 (2026-12-04 장중 1바퀴 + 12-05 장 마감 후 2바퀴)

- 60회 검색 모두 정상, 차단·로그인 요구·잠금 0회. 부계정 정상.
- 한 바퀴 15~17분(20종목), 검색 화면 로딩 p50 5.7초 / p90 7.8초.
- 바퀴당 새 글 108~150, 3바퀴 누적 437글(작성자 340명).
- 장중 추정 언급 속도(글/시간): NVDA ~390, SPY ~390, QQQ ~320, AMD ~250, TSLA ~160, AAPL ~40.
  같은 시점 ApeWisdom(레딧) 24시간 언급: NVDA 1078, SPY 286, QQQ 170, AMD 100, TSLA 47, AAPL 24.
- 홍보 스팸 추정 22%(키워드 기준), 캐시태그 6개 이상 글 12%.
