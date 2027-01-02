# daily-card

그날 레딧 언급이 급증한 종목으로 카드 이미지와 짧은 영어 문구를 만든다. **게시는 하지 않는다.**

```sh
node tools/daily-card/make.mjs --out <폴더>
```

- 결과: `card.png`(2400x1350, 16:9)와 `post.txt`(X 기준 280자 이내)
- 필요한 것: Node 22.13 이상, 설치된 Chrome·Edge·Chromium. 다른 의존성은 없다.
- 공개 API `/api/signals`, `/api/mention-series` 만 읽는다.

## 옵션

| 옵션 | 뜻 |
|---|---|
| `--base` | 데이터를 읽을 서버 (기본 운영, `RADDIT_BASE`) |
| `--site` | 카드·문구에 찍을 공개 주소 (기본 운영). `--base` 를 바꿔도 따라가지 않는다 |
| `--ticker ASTS [--until 2026-12-22T14:00:00Z]` | 한 종목만, 지난 시각 기준으로도 가능 |
| `--force` | 이력이 모자라도 만든다 (확인용) |
| `--chrome` | 브라우저 경로 (`CHROME_PATH`) |

비밀번호가 걸린 서버는 `RADDIT_USER`, `RADDIT_PASSWORD` 환경변수로만 준다.

## 종료 코드

| 코드 | 뜻 |
|---|---|
| 0 | 만들었다 |
| 3 | 오늘은 건너뛴다: 조건에 맞는 종목 없음, 최근 7일 이력 50% 미만, 3시간 넘게 갱신 안 됨 |
| 1 | 오류 |

자동화할 때는 0 일 때만 결과를 쓴다. 건너뛰거나 실패한 날에는 폴더에 전날 파일이 남아 있을 수 있다.

## 고르는 기준 (`card.mjs` 의 `RULES`)

- 급증·강함 등급, 24시간 언급 20건 이상, 배수가 큰 순으로 최대 5종목
- $5 미만, ETF, 단어형 티커(IQ 등)는 뺀다. 같은 회사 티커(GOOG·GOOGL)는 하나만 쓴다.
- 가격·등락률·방향은 싣지 않는다.
- 평소 값이 24시간 전 값일 때는 "usual" 대신 "day before" 로 적는다.

## 문구 형식

```
Reddit mention surges, Dec 22 (last 24h)

ASTS: 140 mentions (usual 8.8)

Mentions show attention, not direction. Not financial advice.
https://raddit-app.duckdns.org/?utm_source=x&lang=en
```

테스트: `node --test tools/daily-card/*.test.mjs`
