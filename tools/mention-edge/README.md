# mention-edge

레딧 언급에 남은 예측력이 있는지, 결과를 보기 전에 고정한 가설 6개([plan.md](plan.md))로 확인한 오프라인 분석이다. 앱은 이 폴더를 쓰지 않는다. 투자 조언이 아니다.

## 결과 (2026-12-31)

**통과 0개, 탈락 5개, 판단 불가 1개.** 앞 기간(2019~2022)에서 좋아 보이던 H1·H3·H5 는 뒤 기간(2023~2024)에서 0 이거나 방향이 뒤집혔다.

값은 매매 방향으로 맞춘 사건 − 비교군 차이(%), 괄호는 95% 구간이다.

| 가설 | 앞 기간 | 뒤 기간 | 비용 | 판정 |
|---|---|---|---|---|
| H1 동반 급등 뒤 되돌림(5일) | +1.31 (−0.03~+2.66) | −0.00 (−2.07~+2.07) | 2.09 | 탈락 |
| H2 조용한 누적(10일) | −0.65 (−1.52~+0.22) | +0.65 (−1.46~+2.77) | 1.46 | 판단 불가 |
| H3 처음 상위 20위(20일) | +2.11 (−0.49~+4.71) | −2.10 (−5.80~+1.59) | 3.17 | 탈락 |
| H4 관심이 꺼지는 속도(5일) | +0.12 (−0.66~+0.90) | −0.48 (−1.29~+0.32) | 1.74 | 탈락 |
| H5 장전 급증 뒤 장중(당일) | +0.11 (−0.02~+0.25) | −0.01 (−0.20~+0.19) | 1.57 | 탈락 |
| H6 $5 미만 급증(5일) | −0.23 (−2.82~+2.35) | +0.18 (−2.14~+2.50) | 4.90 | 탈락 |

## 다시 돌리기

Python 3.12, `numpy pandas pyarrow scipy requests pytest`.

```sh
# 언급: https://zenodo.org/records/22262036 (CC BY 4.0, Quiring 2026) 의 reddit_ticker_mentions_2019_2024.parquet
python prep.py reddit_ticker_mentions_2019_2024.parquet data
for i in 0 1 2; do python fetch.py data $i 3 & done; wait
for i in 0 1 2; do python fetch.py data $i 3 splits & done; wait
python edge.py data out discovery
python edge.py data out holdout        # 한 번만. 재현은 --reproduce
python recheck.py overheat data out    # 결과를 본 뒤 추가한 참고 계산(raddit·posthoc·unmatched 도 있다)
python -m pytest .
```

`data/`와 `out/`은 커밋하지 않는다.
