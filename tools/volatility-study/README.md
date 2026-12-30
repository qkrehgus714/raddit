# volatility-study

레딧 언급 급증(시장 대비 ×3 이상) 첫날 뒤에 변동성·거래량이 커지는지 검증한 오프라인 분석이다. 앱은 이 폴더를 쓰지 않는다.

## 결과 (2026-12-30, 급증 첫날 418건)

**"변동성 예고"로 보여 줄 근거가 없다.** 급증 종목은 다음 날 비슷한 크기 종목보다 더 움직이지만(고저폭 1.41배),
이미 움직이고 있던 종목이라서다. 그날까지의 움직임이 비슷한 종목과 견주면 1.06배, 전날까지 맞추면 1.02배이고,
급증일에 가격이 조용했던 종목은 차이가 없었다.

| 다음 날, 급증 ÷ 비교군 (95% 구간) | 비슷한 시총·가격 | 비슷하게 움직이던 종목 | 전날 움직임까지 맞춤 |
|---|---|---|---|
| 고저폭 | 1.41 (1.29~1.53) | 1.06 (1.02~1.11) | 1.02 (0.98~1.06) |
| 거래량 | 1.25 (1.16~1.35) | 1.05 (1.00~1.10) | 1.03 (0.98~1.08) |
| \|수익률\| | 1.48 (1.26~1.74) | 1.11 (0.98~1.25) | 1.01 (0.88~1.14) |

## 다시 돌리기

Python 3.12, `numpy pandas scipy matplotlib requests`(테스트는 `pytest`). 서버에서는 읽기 전용 질의만 하고 계산은 로컬에서 한다.

```sh
# 1. 이력 DB → data/  (mention_local 은 8~10월 로컬 수집 DB 에서 같은 칼럼으로)
q() { ssh <server> "sudo nice -n 15 python3 - \"$2\"" < dump.py > data/$1.csv.gz; }
q mention  "select ts,ticker,rank,mentions,mentions_24h_ago from mention_snap"
q backfill "select * from mention_backfill"
q bfhour   "select ticker,ts,sum(n) n from mention_backfill_hour group by 1,2"
q bfchunk  "select ticker,sub,kind,after,before from mention_backfill_chunk"
# 2. 야후 시세·실적일
python fetch.py quote data
for i in 0 1 2; do python fetch.py px data $i 3 & done; wait
for i in 0 1 2; do python fetch.py earn data $i 3 & done; wait
# 3. 분석과 그림
python study.py data out                  # 민감도: --match-prev, --rule 20,10,5
python figures.py out
python -m pytest .
```

`data/`는 `.gitignore` 대상이다. `out/`도 커밋하지 않는다.
