# 새 디자인 시안 (항목 71) · Edition — 오늘 레딧이 떠든 종목을 신문 1면처럼

정적 HTML 목업. 실제 앱 코드는 건드리지 않았다. dev 서버의 2026-12-16 13:45 KST 실제 응답
(`/api/signals` · `mention-history` · `mention-live` · `detail` · `mention-series` · `posts`)을
`shared/data.js` 에 그대로 담았고, 지어낸 숫자는 없다.

열기: `edition/index.html` 을 브라우저로 연다(글꼴만 Google Fonts에서 받음).

| 주소 끝 | 뜻 |
|---|---|
| `?lang=ko` / `?lang=en` | 한국어(상승 빨강·하락 파랑) / 영어(상승 초록·하락 빨강) |
| `&theme=light` | 밝은 모드 (기본은 어두운 모드) |
| `&view=detail&tk=BYND` | 상세 차트 (가격 봉 + 레딧 언급 겹침, 5분봉/일봉) |
| `&still=1` | 재생 멈춤, 최신 시각 고정(캡처용) |

움직임: 언급 지도는 지난 12시간을 1시간에 1.4초씩 다시 그린다. 점은 시간 사이를 로그 좌표에서
선형으로 보간해 화면에서 등속으로 이동하고(앱 `mapMotion.glideAt` 과 같은 규칙), 목록의 언급 수도
같이 바뀐다.

`shared/lwc.js` 는 lightweight-charts 5 standalone 빌드(Apache-2.0).

이 브랜치는 시안 비교용이다. dev/main 에 병합하지 않는다.
