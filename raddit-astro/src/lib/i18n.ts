/**
 * 화면 언어 (KO | EN, #206) — 가벼운 사전 + t().
 *
 * - 사전은 ko 가 기준이고 en 은 같은 키를 모두 가져야 한다(타입으로 강제, i18n.test.ts 가 한 번 더 검사).
 * - `{name}` 자리표시자는 두 언어에서 같은 이름이어야 한다.
 * - 런타임 의존성이 없다 — 서버(indicators 요약 문구)와 Dashboard 번들이 같이 쓴다.
 * - 문구 규칙: 가격 예측·투자 권유 표현을 쓰지 않는다. 영어 면책 문구는 "Not financial advice" 그대로.
 */

export type Lang = "ko" | "en";
export const LANGS: readonly Lang[] = ["ko", "en"];
/** 서버가 첫 화면 언어를 고를 때 읽는 쿠키. 같은 값을 localStorage 에도 둔다. */
export const LANG_COOKIE = "raddit-lang";
export const LANG_STORAGE = "raddit-lang";

const ko = {
  // ── 페이지 ──
  "page.title": "레딧 페니주식 워치보드",
  "page.description": "레딧 주식 서브레딧에서 많이 언급되는 페니주식과 언급 급증 신호를 시세·차트와 함께 봅니다. 투자 조언이 아닙니다.",
  "header.stocks": "레딧 페니주식 워치보드",
  "header.crypto": "레딧 크립토 워치보드",
  "header.changelog": "변경이력 보기",
  "header.github": "GitHub에서 보기",
  "header.lang": "언어",
  "header.asOf": "{t} 기준",

  // ── 공통 ──
  "common.loading": "불러오는 중…",
  "common.loadFailed": "불러오기 실패",
  "common.loadFailedMsg": "불러오기 실패: {msg}",
  "common.close": "닫기",
  "common.noTitle": "(제목 없음)",
  "common.times": "{n}회",
  "common.ref": "참고",

  // ── 상대 시각 ──
  "ago.min": "{n}분 전",
  "ago.hour": "{n}시간 전",
  "ago.day": "{n}일 전",
  "ago.today": "오늘",

  // ── 컨트롤 ──
  "ctl.toCrypto": "🪙 크립토로 보기",
  "ctl.toStocks": "📈 주식으로 보기",
  "ctl.subreddit": "서브레딧",
  "ctl.allStocks": "전체 주식 집계",
  "ctl.allStocksSubs": "전체 주식 서브레딧",
  "ctl.allCrypto": "전체 크립토 서브레딧",
  "ctl.priceFilter": "가격 필터",
  "ctl.noFilter": "전체 (필터 없음)",
  "ctl.under": "${p} 미만",
  "ctl.theme": "테마",
  "ctl.themeAll": "전체",
  "ctl.refresh": "새로고침",
  "ctl.viewMode": "보기 모드",
  "ctl.list": "목록",
  "ctl.grid": "스크리너",
  "ctl.signals": "신호",
  "ctl.search": "티커·종목명 검색 (예: TSLA, tesla)",
  "ctl.searchLabel": "종목 검색",
  "ctl.loadingData": "수집 중… (주가 조회에 수십 초 걸릴 수 있음)",
  "search.empty": "검색 결과가 없습니다",
  "search.failed": "검색 실패: {msg}",

  // ── 타일 ──
  "tile.scanned": "스캔한 티커",
  "tile.unitTickers": "개",
  "tile.minMentions": "언급 2회 이상",
  "tile.passed": "필터 통과",
  "tile.unitStocks": "종목",
  "tile.under": "${p} 미만",
  "tile.noPriceFilter": "가격 필터 없음",
  "tile.topMover": "오늘 최고 급등",
  "tile.topMentioned": "최다 언급",
  "tile.unitTimes": "회",

  // ── 보드 제목·힌트 ──
  "board.signals": "레딧 언급 급증 신호",
  "board.crypto": "{name} 언급 상위 코인{price}{theme} · {n}개",
  "board.cryptoPrice": " (<${p})",
  "board.stocksPenny": "{name} 언급 상위 페니주식 (<${p}){theme} · {n}개",
  "board.stocksAll": "{name} 언급 상위 종목{theme} · {n}개",
  "hint.list": "열 제목 클릭 → 정렬 · 행 클릭 → 실시간 차트와 분석",
  "hint.grid": "카드 클릭 → 실시간 차트와 분석",
  "hint.signals": "점·종목 클릭 → 72시간 언급과 가격(참고)",

  // ── 목록 표 ──
  "col.rank": "전체순위",
  "col.ticker": "티커 / 종목명",
  "col.price": "현재가",
  "col.chg": "등락",
  "col.bidask": "호가 (매수%)",
  "col.mentions": "언급 (24h)",
  "col.upvotes": "업보트",
  "col.move": "순위변동",
  "col.vol": "거래량",
  "list.empty": "조건에 맞는 종목이 없습니다",
  "list.newDelta": "신규",
  "list.bidaskThin": "호가잔량 얕음 — 참고용",
  "list.bidaskTitle": "매수 {buy}% · 매도 {sell}%",
  "grid.mentions": "언급 {n}",
  "grid.rank": "순위 {n}",
  "grid.bidask": "호가 {v}",

  // ── 장외 배지 ──
  "sess.regular": "정규장",
  "sess.pre": "프리",
  "sess.post": "애프터",
  "sess.overnight": "야간",
  "ext.nightNote": " · 야간 거래 — 거래가 얇아 참고용",

  // ── 신호 탭 ──
  "sig.loadFailed": "신호를 불러오지 못했습니다",
  "sig.queryFailed": "신호 조회 실패",
  "sig.loading": "신호 불러오는 중",
  "sig.stocksOnly": "신호는 주식만 지원합니다",
  "sig.note": "레딧 언급이 평소보다 급증한 종목입니다. 과거 데이터상 가격 예측력은 확인되지 않았습니다.",
  "sig.session.overnight": "야간 거래 중 · 가격은 참고용",
  "sig.session.pre": "프리마켓 · 가격은 참고용",
  "sig.session.regular": "정규장",
  "sig.session.post": "애프터마켓 · 가격은 참고용",
  "sig.session.closed": "휴장",
  "sig.p1.overnight": "야간 거래가 포함(참고용 · 야후 기준 Blue Ocean ATS 체결가)",
  "sig.p1.overnightNone": "야간 체결 없음 · 직전 정규장 등락",
  "sig.p1.ext": "장외가 포함 · 전일 종가 대비",
  "sig.p1.regular": "전일 종가 대비",
  "sig.nightTitle": "야간 세션 가격 — 거래가 얇아 참고용",
  "sig.extTitle": "장외 체결가 — 거래가 얇아 참고용",
  "sig.unrelTitle": "가격은 급등했지만 레딧 언급은 늘지 않은 종목",
  "sig.unrel": "레딧 밖 급등",
  "sig.unrelEmpty": "레딧 밖 급등 종목이 없습니다",
  "sig.col.stock": "종목",
  "sig.col.price": "현재가",
  "sig.col.p1": "당일",
  "sig.col.p5": "5일",
  "sig.col.mentions": "언급",
  "sig.col.source": "출처",
  "sig.col.short": "숏 비중",
  "sig.src.screener": "스크리너",
  "sig.src.watch": "감시",

  // ── 신호 단계 ──
  "stage.early": "언급 먼저",
  "stage.active": "가격 동반",
  "stage.down": "가격 반대",
  "stageDesc.early": "언급↑ · 가격은 아직 조용",
  "stageDesc.active": "언급↑ · 가격도 오름",
  "stageDesc.down": "언급↑ · 가격은 내림 (악재·실적 반응일 수 있음)",
  "level.strong": "강",
  "level.surge": "급증",
  "level.watch": "관찰",

  // ── 언급 지도 ──
  "map.title": "레딧 언급 지도",
  "map.hourly": "지도 이력 1시간 단위",
  "map.live": "실시간 {checked} 확인 · 값 변경 {changed} · 레딧 언급(ApeWisdom 24시간 누계)을 서버가 {every}마다 확인 · 지도 이력 1시간 단위",
  "map.everyMin": "{n}분",
  "map.everySec": "{n}초",
  "map.pause": "일시정지",
  "map.play": "72시간 재생",
  "map.reduced": "움직임 줄이기 설정이라 자동 재생을 끕니다",
  "map.liveTag": " · 실시간",
  "map.speed": "재생 속도",
  "map.time": "지도 시각",
  "map.latest": "최신",
  "map.sub": "가로 = 평소 언급, 세로 = 지금 언급(24시간, 둘 다 로그). 색칠한 영역은 평소의 3배를 넘은 곳 — 등급(관찰·급증·강)은 배수에 최소 언급 수와 증가량 조건까지 맞아야 붙습니다.",
  "map.tempBase": " 평소 기준을 낼 시간 스냅샷이 부족해 평소 = 24시간 전 값입니다.",
  "map.noHistory": "이력이 아직 없습니다",
  "map.historyFailed": "언급 이력을 불러오지 못했습니다",
  "map.aria": "평소 대비 지금 레딧 언급 지도",
  "map.line1": "×1 평소와 같음",
  "map.line3": "×3 신호 기준",
  "map.axisX": "평소 언급(회) →",
  "map.axisY": "↑ 지금 언급(회)",
  "map.detail": "{tk} 상세",
  "map.pulse": " · 최근 3시간 언급 +{pct}%/시",
  "map.now": "지금 신호",
  "map.at": "{hm} 신호",
  "map.count": "{n}종목",
  "map.none": "이 시각엔 강·급증 종목이 없습니다",
  "map.rowM": "{m}회 · 평소 {b}",
  "map.detM": "지금 {m}회 · 평소 {b}회",
  "map.redditRank": " · 레딧 {n}위",
  "map.offList": "이 시각엔 레딧 언급 목록 밖",
  "map.spark": "{tk} 72시간 언급",
  "map.sparkCap": "실선 지금 언급 · 점선 평소 · 점점선 ×3 기준 — 최근 {n}시간",
  "map.sparkLive": " + 실시간",
  "map.priceNow": "가격(참고)",
  "map.priceAt": "지금 가격(참고)",
  "map.noQuote": "시세 없음 — 상세 차트에서 확인",
  "map.offSignals": "신호 목록 밖",
  "map.checkDetail": "{why} — 상세 차트에서 확인",
  "map.p1": "당일 {v}",
  "map.priceLoading": "가격 불러오는 중…",
  "map.noPrice": "가격 이력 없음",
  "map.pxAria": "{tk} 최근 30거래일 종가",
  "map.pxCap": "최근 {n}거래일 종가 {lo}–{hi} (참고)",
  "map.open": "상세 차트·지표 열기",
  "map.warn": "관심이 늘었다는 뜻일 뿐 가격 방향을 예측하지 않습니다.",
  "map.weekdays": "일월화수목금토",

  // ── 상세 모달 ──
  "dlg.redditFromMap": "레딧 24시간({at}): 언급 {m}회 · 평소 {b}회 · ×{ratio}",
  "dlg.stageNow": " · {stage}",
  "dlg.stageCurrent": " (현재 단계: {stage})",
  "dlg.notInTopAt": "이 시각 레딧 언급 상위 목록에 없는 종목",
  "dlg.reddit": "레딧 24시간: 언급 {m}회 · 업보트 {up} · 순위변동 {move}",
  "dlg.notInTop": "현재 레딧 언급 상위 목록에 없는 종목",
  "dlg.extRef": "{tag} {price} (참고)",
  "dlg.extTitle": "장외 체결가 — 차트의 현재가는 정규장 가격",
  "dlg.chartLoading": "차트 불러오는 중…",
  "dlg.updated": "{t} 갱신 · {where}",
  "dlg.autoRefresh": " · 60초마다 자동 갱신",
  "dlg.noQuoteData": "시세 데이터를 찾을 수 없습니다",
  "dlg.noChartData": "표시할 시세 데이터가 없습니다",
  "range.min": "5분",
  "range.day": "일",
  "range.week": "주",
  "range.month": "월",
  "range.year": "년",
  "candle.min": "5분봉",
  "candle.day": "일봉",
  "candle.week": "주봉",
  "candle.month": "월봉",
  "candle.year": "연봉",
  "chart.divergence": "다이버전스",
  "chart.mentions": "레딧 언급",
  "chart.legendM": "레딧 언급(24시간, 위 띠)",
  "chart.legendB": "평소",
  "chart.legendK": "×3 기준",
  "chart.to5m": "5분봉으로 보기",
  "chart.legendE": "보관소 추정(실측 이전)",
  "chart.markerLive": "실측",
  "chart.tipOhlc": "시 {o} · 고 {h} · 저 {l}",
  "chart.tipVol": " · 거래량 {v}",
  "chart.tipMen": "레딧 언급 {m}회",
  "chart.tipBase": " · 평소 {b}회",
  "chart.tipMenEst": "레딧 언급 약 {m}회 (보관소 추정)",
  "chart.prevClose": "전일종가",
  "chart.meta": "{candle} {span} · 고가 {hi} · 저가 {lo}",
  "chart.metaPrev": " · 전일 종가 {p} (점선)",
  "chart.metaStart": " · 점선은 구간 시작가",
  "chart.metaKst": " · 한국시간 기준",
  "chart.menUnit": "{n}회",
  "men.failed": "레딧 언급 이력을 불러오지 못했습니다",
  "men.none": "저장된 레딧 언급 이력이 없는 종목입니다",
  "men.coarse": "언급 이력이 {since}부터라 이 범위에선 장 마감 기준 {n}봉뿐이어서 선을 그리지 않습니다 ({min}봉부터 표시)",
  "men.gap": "이 구간에는 레딧 언급 이력이 없습니다 (이력 {since}부터)",
  "men.since": "이력 {since}부터",
  "men.sinceClose": "장 마감(16:00 ET) 시각 값 · 이력 {since}부터",
  "men.estNote": " · {until} 이전은 보관소 추정(Arctic Shift ×{ratio}, 상관 {corr})",
  "bidask.label": "호가 잔량 매수 {buy}% · 매도 {sell}%",
  "st.title": "StockTwits 여론",
  "st.split": "{bull}% 매수 · {bear}% 매도 (태그 {n}건)",
  "st.noMessages": "최근 메시지가 없습니다",
  "st.bullish": "매수",
  "st.bearish": "매도",
  "st.failed": "StockTwits 불러오기 실패",
  "st.none": "StockTwits 데이터 없음",

  // ── 기술적 분석 ──
  "ta.title": "기술적 분석",
  "ta.rsi": "RSI (14일)",
  "ta.macd": "MACD (12·26·9)",
  "ta.bb": "볼린저 %B",
  "ta.sma20": "20일 이평선",
  "ta.sma50": "50일 이평선",
  "ta.range52": "52주 최고 / 최저",
  "ta.volRatio": "거래량 (20일 평균 대비)",
  "ta.volRatioV": "{v}배",
  "ta.volatility": "일평균 변동폭 (20일)",
  "ta.disclaimer": "1년 일봉 기준으로 자동 계산된 참고 지표이며, 투자 판단의 근거가 아닙니다.",
  // 서버 analyze() 가 만드는 문구 — 키로도 내려 보내 화면 언어로 다시 그린다
  "an.insufficient": "시세 데이터가 부족해 분석할 수 없습니다.",
  "an.sum.pos2": "단기 기술 지표가 대체로 긍정적입니다.",
  "an.sum.neg2": "단기 기술 지표가 대체로 부정적입니다.",
  "an.sum.pos1": "기술 지표가 약간 긍정적입니다.",
  "an.sum.neg1": "기술 지표가 약간 부정적입니다.",
  "an.sum.mixed": "기술 지표가 혼조세로, 뚜렷한 방향성이 없습니다.",
  "an.lbl.trend": "추세",
  "an.lbl.rsi": "RSI",
  "an.lbl.macd": "MACD",
  "an.lbl.bb": "볼린저",
  "an.lbl.w52": "52주",
  "an.lbl.vol": "거래량",
  "an.lbl.flow": "수급",
  "an.lbl.volatility": "변동성",
  "an.trend.up": "20·50일 이동평균선 위 — 단·중기 상승 추세",
  "an.trend.down": "20·50일 이동평균선 아래 — 단·중기 하락 추세",
  "an.trend.mixed": "이동평균선이 엇갈려 방향성이 뚜렷하지 않음",
  "an.rsi.over": "RSI {v} — 과매수 구간(70 이상)",
  "an.rsi.under": "RSI {v} — 과매도 구간(30 이하)",
  "an.rsi.neutral": "RSI {v} — 중립 구간",
  "an.macd.golden": "골든크로스 {when} 발생 — 모멘텀 상승 전환",
  "an.macd.dead": "데드크로스 {when} 발생 — 모멘텀 하락 전환",
  "an.macd.above": "MACD가 시그널선 위 — 상승 모멘텀",
  "an.macd.below": "MACD가 시그널선 아래 — 하락 모멘텀",
  "an.macdText.golden": "골든크로스 {when}",
  "an.macdText.dead": "데드크로스 {when}",
  "an.macdText.up": "상승 모멘텀",
  "an.macdText.down": "하락 모멘텀",
  "an.bb.above": "상단 밴드 이탈 (%B {v}) — 단기 과열",
  "an.bb.below": "하단 밴드 이탈 (%B {v}) — 과매도 구간",
  "an.bb.squeeze": "밴드 폭이 최근 6개월 최저 수준으로 수축",
  "an.w52.high": "52주 범위 상단 {v}% 지점 — 고점 부근",
  "an.w52.low": "52주 범위 하단 {v}% 지점 — 저점 부근",
  "an.w52.mid": "52주 범위의 {v}% 지점",
  "an.vol.spike": "20일 평균의 {v}배 — 거래 폭증",
  "an.vol.high": "20일 평균의 {v}배 — 평소보다 활발",
  "an.vol.low": "20일 평균의 {v}배 — 한산한 편",
  "an.vol.normal": "20일 평균의 {v}배 — 보통 수준",
  "an.flow.thinRally": "5일간 {v}% 올랐지만 거래량은 감소 — 거래량 없는 상승",
  "an.flow.backedRally": "5일간 {v}% 상승에 거래량 증가 동반",
  "an.flow.heavyDrop": "5일간 {v}% 하락에 거래량 증가",
  "an.volatility.high": "최근 20일 일평균 ±{v}% — 변동성이 매우 큼",

  // ── 공매도 ──
  "short.title": "공매도",
  "short.note": "잔고: 격주 보고(~2주 지연) · 비중: 전일",
  "short.loading": "공매도 데이터 불러오는 중…",
  "short.failed": "공매도 데이터 불러오기 실패",
  "short.float": "공매도 잔고 / 유통주식",
  "short.asOf": " (기준 {d})",
  "short.out": "발행주식 대비",
  "short.days": "숏 커버 소요일",
  "short.daysV": "{v}일",
  "short.daily": "전일 공매도 거래 비중",

  // ── 내부자 매매 ──
  "ins.title": "내부자 매매",
  "ins.note": "SEC Form 4 · 최근 6개월",
  "ins.loading": "내부자 매매 데이터 불러오는 중…",
  "ins.failed": "내부자 매매 데이터 불러오기 실패",
  "ins.none": "최근 내부자 거래 공시가 없습니다",
  "ins.net": "순증감 주식수 (6개월)",
  "ins.shares": "{n}주",
  "ins.netPct": "내부자 보유 대비",
  "ins.counts": "취득 / 처분 건수",
  "ins.noTx": "최근 거래 내역이 없습니다",
  "ins.anon": "(이름 비공개)",
  "ins.footnote": "취득에는 시장 매수 외에 옵션 행사·주식 보상이 포함됩니다. SEC Form 4 공시를 Yahoo Finance 가 집계한 참고 정보이며, 투자 권유나 주가 예측이 아닙니다.",
  "ins.kind.sale": "매도",
  "ins.kind.purchase": "매수",
  "ins.kind.exercise": "옵션 행사",
  "ins.kind.award": "주식 보상",
  "ins.kind.gift": "증여",
  "ins.kind.other": "기타",

  // ── 게시물·뉴스 ──
  "posts.reddit": "레딧 게시물 (최근 1개월)",
  "posts.redditFailed": "레딧 불러오기 실패 (잠시 후 다시 시도해 주세요)",
  "posts.redditNone": "최근 1개월 내 관련 게시물이 없습니다",
  "posts.news": "관련 뉴스",
  "posts.newsFailed": "뉴스 불러오기 실패",
  "posts.newsNone": "관련 뉴스가 없습니다",

  // ── 재무·공시 ──
  "fund.loading": "재무/공시 불러오는 중…",
  "fund.noSec": "SEC 공시 의무 없음 (OTC/소형주 가능)",
  "fund.title": "재무 하이라이트",
  "fund.asOf": "{d} 기준",
  "fund.none": "재무 데이터가 없습니다",
  "fund.revenue": "매출",
  "fund.netIncome": "순이익",
  "fund.assets": "총자산",
  "fund.cash": "현금·단기투자",
  "fund.opcf": "영업현금흐름",
  "fund.filings": "SEC 공시",
  "fund.noFilings": "최근 관련 공시가 없습니다",
  "fund.annual": "연간 · {ym} 결산",
  "fund.months": "{n}개월 · ~{ym}",

  // ── 변경이력 ──
  "cl.title": "변경이력",
  "cl.empty": "아직 등록된 릴리스가 없습니다.",
  "cl.noNotes": "(릴리스 노트 없음)",
  "cl.failed": "이력을 불러오지 못했습니다.",

  // ── 푸터 ──
  "footer.title": "데이터 수집 방식",
  "footer.li1": "ApeWisdom이 주요 주식 서브레딧을 30분마다 스캔해 대문자(AMD)·$ 접두사($aapl) 패턴으로 티커를 집계합니다. 이 서버가 새로고침마다 그 API와 Yahoo Finance를 대신 호출합니다 (2분 캐시).",
  "footer.li2": "EU, IQ, API처럼 일반 단어·약어와 겹쳐 잘못 집계될 가능성이 높은 티커는 목록에서 자동으로 제외합니다.",
  "footer.disclaimer": "언급량은 관심도 지표일 뿐 투자 판단의 근거가 아닙니다. 페니주식은 변동성과 조작 위험이 큽니다.",
} as const satisfies Record<string, string>;

export type MsgKey = keyof typeof ko;

const en: Record<MsgKey, string> = {
  "page.title": "Reddit Penny Stock Watchboard",
  "page.description": "Which penny stocks is Reddit talking about? Live mention counts, mention spikes, prices and charts in one board. Not financial advice.",
  "header.stocks": "Reddit Penny Stock Watchboard",
  "header.crypto": "Reddit Crypto Watchboard",
  "header.changelog": "View changelog",
  "header.github": "View on GitHub",
  "header.lang": "Language",
  "header.asOf": "as of {t} KST",

  "common.loading": "Loading…",
  "common.loadFailed": "Failed to load",
  "common.loadFailedMsg": "Failed to load: {msg}",
  "common.close": "Close",
  "common.noTitle": "(untitled)",
  "common.times": "{n}",
  "common.ref": "for reference",

  "ago.min": "{n}m ago",
  "ago.hour": "{n}h ago",
  "ago.day": "{n}d ago",
  "ago.today": "today",

  "ctl.toCrypto": "🪙 Switch to crypto",
  "ctl.toStocks": "📈 Switch to stocks",
  "ctl.subreddit": "Subreddit",
  "ctl.allStocks": "All stock subs",
  "ctl.allStocksSubs": "All stock subreddits",
  "ctl.allCrypto": "All crypto subreddits",
  "ctl.priceFilter": "Price",
  "ctl.noFilter": "Any (no filter)",
  "ctl.under": "Under ${p}",
  "ctl.theme": "Theme",
  "ctl.themeAll": "All",
  "ctl.refresh": "Refresh",
  "ctl.viewMode": "View mode",
  "ctl.list": "List",
  "ctl.grid": "Screener",
  "ctl.signals": "Signals",
  "ctl.search": "Search ticker/name (e.g. TSLA)",
  "ctl.searchLabel": "Search stocks",
  "ctl.loadingData": "Collecting… (price lookups can take a few dozen seconds)",
  "search.empty": "No results",
  "search.failed": "Search failed: {msg}",

  "tile.scanned": "Tickers scanned",
  "tile.unitTickers": "",
  "tile.minMentions": "2+ mentions",
  "tile.passed": "Passed filter",
  "tile.unitStocks": "",
  "tile.under": "Under ${p}",
  "tile.noPriceFilter": "No price filter",
  "tile.topMover": "Top gainer today",
  "tile.topMentioned": "Most mentioned",
  "tile.unitTimes": "",

  "board.signals": "Reddit mention spike signals",
  "board.crypto": "Most-mentioned coins · {name}{price}{theme} · {n}",
  "board.cryptoPrice": " (<${p})",
  "board.stocksPenny": "Most-mentioned penny stocks (<${p}) · {name}{theme} · {n}",
  "board.stocksAll": "Most-mentioned stocks · {name}{theme} · {n}",
  "hint.list": "Click a header to sort · click a row for live chart and analysis",
  "hint.grid": "Click a card for live chart and analysis",
  "hint.signals": "Click a dot or ticker for 72h mentions and price (for reference)",

  "col.rank": "Rank",
  "col.ticker": "Ticker / Name",
  "col.price": "Price",
  "col.chg": "Change",
  "col.bidask": "Bid/Ask (buy%)",
  "col.mentions": "Mentions (24h)",
  "col.upvotes": "Upvotes",
  "col.move": "Rank Δ",
  "col.vol": "Volume",
  "list.empty": "No stocks match these filters",
  "list.newDelta": "new",
  "list.bidaskThin": "Thin order book — for reference only",
  "list.bidaskTitle": "Buy {buy}% · Sell {sell}%",
  "grid.mentions": "Mentions {n}",
  "grid.rank": "Rank {n}",
  "grid.bidask": "Bid {v}",

  "sess.regular": "Regular",
  "sess.pre": "Pre",
  "sess.post": "After",
  "sess.overnight": "Overnight",
  "ext.nightNote": " · overnight trading — thin volume, for reference only",

  "sig.loadFailed": "Couldn't load signals",
  "sig.queryFailed": "Signal lookup failed",
  "sig.loading": "Loading signals",
  "sig.stocksOnly": "Signals are available for stocks only",
  "sig.note": "Stocks whose Reddit mentions are spiking above their usual level. Historical data has not shown any price-predictive power.",
  "sig.session.overnight": "Overnight session · prices for reference only",
  "sig.session.pre": "Pre-market · prices for reference only",
  "sig.session.regular": "Regular session",
  "sig.session.post": "After-hours · prices for reference only",
  "sig.session.closed": "Market closed",
  "sig.p1.overnight": "Includes overnight trades (for reference · Blue Ocean ATS prints via Yahoo)",
  "sig.p1.overnightNone": "No overnight trades yet · last regular-session change",
  "sig.p1.ext": "Includes extended-hours price · vs. previous close",
  "sig.p1.regular": "vs. previous close",
  "sig.nightTitle": "Overnight session price — thin volume, for reference only",
  "sig.extTitle": "Extended-hours price — thin volume, for reference only",
  "sig.unrelTitle": "Price spiked but Reddit mentions did not rise",
  "sig.unrel": "Movers outside Reddit",
  "sig.unrelEmpty": "No movers outside Reddit right now",
  "sig.col.stock": "Stock",
  "sig.col.price": "Price",
  "sig.col.p1": "1D",
  "sig.col.p5": "5D",
  "sig.col.mentions": "Mentions",
  "sig.col.source": "Source",
  "sig.col.short": "Short vol",
  "sig.src.screener": "Screener",
  "sig.src.watch": "Watchlist",

  "stage.early": "Talk first",
  "stage.active": "Price along",
  "stage.down": "Price against",
  "stageDesc.early": "Mentions ↑ · price still quiet",
  "stageDesc.active": "Mentions ↑ · price up too",
  "stageDesc.down": "Mentions ↑ · price down (may be bad news or earnings)",
  "level.strong": "Strong",
  "level.surge": "Surge",
  "level.watch": "Watch",

  "map.title": "Reddit mention map",
  "map.hourly": "Map history in 1-hour steps",
  "map.live": "Live check {checked} · last change {changed} · server checks Reddit mentions (ApeWisdom 24h total) every {every} · map history in 1-hour steps",
  "map.everyMin": "{n} min",
  "map.everySec": "{n}s",
  "map.pause": "Pause",
  "map.play": "Play last 72h",
  "map.reduced": "Autoplay is off because reduced motion is on",
  "map.liveTag": " · live",
  "map.speed": "Playback speed",
  "map.time": "Map time",
  "map.latest": "Latest",
  "map.sub": "Across = usual mentions, up = mentions now (24h, both log scale). The shaded area is 3× the usual level or more — a grade (Watch · Surge · Strong) also needs a minimum mention count and increase.",
  "map.tempBase": " Not enough hourly snapshots for a usual level yet, so usual = the value 24h ago.",
  "map.noHistory": "No history yet",
  "map.historyFailed": "Couldn't load mention history",
  "map.aria": "Map of Reddit mentions now vs. usual",
  "map.line1": "×1 same as usual",
  "map.line3": "×3 signal line",
  "map.axisX": "Usual mentions →",
  "map.axisY": "↑ Mentions now",
  "map.detail": "{tk} details",
  "map.pulse": " · mentions +{pct}%/h over the last 3h",
  "map.now": "Signals now",
  "map.at": "Signals at {hm}",
  "map.count": "{n} stocks",
  "map.none": "No Strong or Surge stocks at this time",
  "map.rowM": "{m} · usual {b}",
  "map.detM": "Now {m} · usual {b}",
  "map.redditRank": " · Reddit #{n}",
  "map.offList": "Not in Reddit's mention list at this time",
  "map.spark": "{tk} mentions over 72h",
  "map.sparkCap": "Solid: mentions now · dashed: usual · dotted: ×3 line — last {n}h",
  "map.sparkLive": " + live",
  "map.priceNow": "Price (ref.)",
  "map.priceAt": "Current price (ref.)",
  "map.noQuote": "No quote — see the detail chart",
  "map.offSignals": "Not in the signal list",
  "map.checkDetail": "{why} — see the detail chart",
  "map.p1": "1D {v}",
  "map.priceLoading": "Loading price…",
  "map.noPrice": "No price history",
  "map.pxAria": "{tk} closes over the last 30 trading days",
  "map.pxCap": "Closes over the last {n} trading days {lo}–{hi} (ref.)",
  "map.open": "Open detail chart & indicators",
  "map.warn": "This only shows rising interest. It does not predict price direction.",
  "map.weekdays": "Sun,Mon,Tue,Wed,Thu,Fri,Sat",

  "dlg.redditFromMap": "Reddit 24h ({at}): {m} mentions · usual {b} · ×{ratio}",
  "dlg.stageNow": " · {stage}",
  "dlg.stageCurrent": " (current stage: {stage})",
  "dlg.notInTopAt": "Not in Reddit's most-mentioned list at this time",
  "dlg.reddit": "Reddit 24h: {m} mentions · {up} upvotes · rank change {move}",
  "dlg.notInTop": "Not currently in Reddit's most-mentioned list",
  "dlg.extRef": "{tag} {price} (ref.)",
  "dlg.extTitle": "Extended-hours price — the chart's price is the regular session",
  "dlg.chartLoading": "Loading chart…",
  "dlg.updated": "Updated {t} KST · {where}",
  "dlg.autoRefresh": " · refreshes every 60s",
  "dlg.noQuoteData": "No price data found",
  "dlg.noChartData": "No price data to show",
  "range.min": "5m",
  "range.day": "D",
  "range.week": "W",
  "range.month": "M",
  "range.year": "Y",
  "candle.min": "5-min candles",
  "candle.day": "Daily",
  "candle.week": "Weekly",
  "candle.month": "Monthly",
  "candle.year": "Yearly",
  "chart.divergence": "Divergence",
  "chart.mentions": "Reddit mentions",
  "chart.legendM": "Reddit mentions (24h, top band)",
  "chart.legendB": "Usual",
  "chart.legendK": "×3 line",
  "chart.to5m": "View 5-min",
  "chart.legendE": "Archive estimate (before tracking)",
  "chart.markerLive": "Tracked",
  "chart.tipOhlc": "O {o} · H {h} · L {l}",
  "chart.tipVol": " · Vol {v}",
  "chart.tipMen": "Reddit mentions {m}",
  "chart.tipBase": " · usual {b}",
  "chart.tipMenEst": "Reddit mentions ~{m} (archive estimate)",
  "chart.prevClose": "Prev close",
  "chart.meta": "{candle} {span} · High {hi} · Low {lo}",
  "chart.metaPrev": " · Prev close {p} (dashed)",
  "chart.metaStart": " · dashed line = period open",
  "chart.metaKst": " · times in KST",
  "chart.menUnit": "{n}",
  "men.failed": "Couldn't load Reddit mention history",
  "men.none": "No stored Reddit mention history for this stock",
  "men.coarse": "Mention history starts {since}, so this range has only {n} daily-close points — line hidden (shown from {min})",
  "men.gap": "No Reddit mention history in this period (history from {since})",
  "men.since": "History from {since}",
  "men.sinceClose": "Values at market close (16:00 ET) · history from {since}",
  "men.estNote": " · before {until}: archive estimate (Arctic Shift ×{ratio}, corr {corr})",
  "bidask.label": "Order book: buy {buy}% · sell {sell}%",
  "st.title": "StockTwits sentiment",
  "st.split": "{bull}% bullish · {bear}% bearish ({n} tagged)",
  "st.noMessages": "No recent messages",
  "st.bullish": "Bullish",
  "st.bearish": "Bearish",
  "st.failed": "Failed to load StockTwits",
  "st.none": "No StockTwits data",

  "ta.title": "Technical analysis",
  "ta.rsi": "RSI (14d)",
  "ta.macd": "MACD (12·26·9)",
  "ta.bb": "Bollinger %B",
  "ta.sma20": "20-day MA",
  "ta.sma50": "50-day MA",
  "ta.range52": "52-week high / low",
  "ta.volRatio": "Volume (vs. 20d avg)",
  "ta.volRatioV": "{v}×",
  "ta.volatility": "Avg daily move (20d)",
  "ta.disclaimer": "Indicators are calculated automatically from 1 year of daily candles, for reference only. Not financial advice.",
  "an.insufficient": "Not enough price data to analyze.",
  "an.sum.pos2": "Short-term technical indicators lean mostly positive.",
  "an.sum.neg2": "Short-term technical indicators lean mostly negative.",
  "an.sum.pos1": "Technical indicators lean slightly positive.",
  "an.sum.neg1": "Technical indicators lean slightly negative.",
  "an.sum.mixed": "Technical indicators are mixed, with no clear direction.",
  "an.lbl.trend": "Trend",
  "an.lbl.rsi": "RSI",
  "an.lbl.macd": "MACD",
  "an.lbl.bb": "Bollinger",
  "an.lbl.w52": "52W",
  "an.lbl.vol": "Volume",
  "an.lbl.flow": "Flow",
  "an.lbl.volatility": "Volatility",
  "an.trend.up": "Above the 20- and 50-day MAs — short/mid-term uptrend",
  "an.trend.down": "Below the 20- and 50-day MAs — short/mid-term downtrend",
  "an.trend.mixed": "Moving averages are mixed — no clear direction",
  "an.rsi.over": "RSI {v} — overbought zone (70+)",
  "an.rsi.under": "RSI {v} — oversold zone (30 or below)",
  "an.rsi.neutral": "RSI {v} — neutral zone",
  "an.macd.golden": "Golden cross {when} — momentum turned up",
  "an.macd.dead": "Death cross {when} — momentum turned down",
  "an.macd.above": "MACD above signal line — upward momentum",
  "an.macd.below": "MACD below signal line — downward momentum",
  "an.macdText.golden": "Golden cross {when}",
  "an.macdText.dead": "Death cross {when}",
  "an.macdText.up": "Upward momentum",
  "an.macdText.down": "Downward momentum",
  "an.bb.above": "Above upper band (%B {v}) — short-term overheated",
  "an.bb.below": "Below lower band (%B {v}) — oversold zone",
  "an.bb.squeeze": "Band width at its narrowest in 6 months",
  "an.w52.high": "At {v}% of the 52-week range — near the high",
  "an.w52.low": "At {v}% of the 52-week range — near the low",
  "an.w52.mid": "At {v}% of the 52-week range",
  "an.vol.spike": "{v}× the 20-day average — volume surge",
  "an.vol.high": "{v}× the 20-day average — busier than usual",
  "an.vol.low": "{v}× the 20-day average — quiet",
  "an.vol.normal": "{v}× the 20-day average — normal",
  "an.flow.thinRally": "{v}% over 5 days on falling volume — rally without volume",
  "an.flow.backedRally": "{v}% over 5 days with rising volume",
  "an.flow.heavyDrop": "{v}% over 5 days with rising volume",
  "an.volatility.high": "Avg daily move ±{v}% over 20 days — very volatile",

  "short.title": "Short interest",
  "short.note": "Interest: biweekly (~2 wk lag) · volume: prev. day",
  "short.loading": "Loading short data…",
  "short.failed": "Failed to load short data",
  "short.float": "Short interest / float",
  "short.asOf": " (as of {d})",
  "short.out": "% of shares out",
  "short.days": "Days to cover",
  "short.daysV": "{v}d",
  "short.daily": "Prev-day short volume",

  "ins.title": "Insider trades",
  "ins.note": "SEC Form 4 · last 6 months",
  "ins.loading": "Loading insider trades…",
  "ins.failed": "Failed to load insider trades",
  "ins.none": "No recent insider filings",
  "ins.net": "Net shares (6 mo)",
  "ins.shares": "{n} sh",
  "ins.netPct": "vs. insider holdings",
  "ins.counts": "Buys / sells",
  "ins.noTx": "No recent transactions",
  "ins.anon": "(name withheld)",
  "ins.footnote": "Buys include option exercises and stock awards, not just open-market purchases. Aggregated by Yahoo Finance from SEC Form 4 filings, for reference only. Not financial advice.",
  "ins.kind.sale": "Sale",
  "ins.kind.purchase": "Purchase",
  "ins.kind.exercise": "Option exercise",
  "ins.kind.award": "Stock award",
  "ins.kind.gift": "Gift",
  "ins.kind.other": "Other",

  "posts.reddit": "Reddit posts (last month)",
  "posts.redditFailed": "Failed to load Reddit (please try again shortly)",
  "posts.redditNone": "No related posts in the last month",
  "posts.news": "Related news",
  "posts.newsFailed": "Failed to load news",
  "posts.newsNone": "No related news",

  "fund.loading": "Loading financials/filings…",
  "fund.noSec": "No SEC filing requirement (may be OTC or a small cap)",
  "fund.title": "Financial highlights",
  "fund.asOf": "as of {d}",
  "fund.none": "No financial data",
  "fund.revenue": "Revenue",
  "fund.netIncome": "Net income",
  "fund.assets": "Total assets",
  "fund.cash": "Cash & ST investments",
  "fund.opcf": "Operating cash flow",
  "fund.filings": "SEC filings",
  "fund.noFilings": "No recent relevant filings",
  "fund.annual": "Annual · FY ending {ym}",
  "fund.months": "{n} mo · to {ym}",

  "cl.title": "Changelog",
  "cl.empty": "No releases yet.",
  "cl.noNotes": "(no release notes)",
  "cl.failed": "Couldn't load the changelog.",

  "footer.title": "How the data is collected",
  "footer.li1": "ApeWisdom scans major stock subreddits every 30 minutes and counts tickers written in caps (AMD) or with a $ prefix ($aapl). This server calls that API and Yahoo Finance on each refresh (2-minute cache).",
  "footer.li2": "Tickers that collide with common words or abbreviations, like EU, IQ and API, are excluded automatically because they are likely miscounted.",
  "footer.disclaimer": "Mention counts measure attention only. Penny stocks are highly volatile and prone to manipulation. Not financial advice.",
};

export const MESSAGES: Record<Lang, Record<MsgKey, string>> = { ko, en };

export type Params = Record<string, string | number>;

/** 사전 문구에 자리표시자를 채운다. 모르는 키는 키 그대로(빈 화면보다 낫다). */
export function translate(lang: Lang, key: MsgKey, params?: Params): string {
  const s = MESSAGES[lang]?.[key] ?? MESSAGES.ko[key] ?? key;
  return params ? s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m)) : s;
}

/**
 * 서버 analyze() 문구 — params.days 가 있으면 {when}(오늘 / N일 전)을 화면 언어로 채운다.
 */
export function analysisText(lang: Lang, key: MsgKey, params?: Params): string {
  if (params && typeof params.days === "number") {
    const d = params.days;
    params = { ...params, when: d === 0 ? translate(lang, "ago.today") : translate(lang, "ago.day", { n: d }) };
  }
  return translate(lang, key, params);
}

export type T = (key: MsgKey, params?: Params) => string;
export const makeT = (lang: Lang): T => (key, params) => translate(lang, key, params);

export const isLang = (v: unknown): v is Lang => v === "ko" || v === "en";

/** "ko", "ko-KR" → ko. 그 밖의 모든 언어 → en. */
export function langFromLocale(locale: string | null | undefined): Lang {
  return /^ko(-|_|$)/i.test((locale ?? "").trim()) ? "ko" : "en";
}

/**
 * 첫 화면 언어 — ?lang= > 저장된 선택 > 브라우저 언어(서버에선 Accept-Language 첫 항목).
 * 브라우저 언어조차 없으면(크롤러 등) 영어.
 */
export function resolveLang(o: { query?: string | null; saved?: string | null; locale?: string | null }): Lang {
  if (isLang(o.query)) return o.query;
  if (isLang(o.saved)) return o.saved;
  return langFromLocale(o.locale);
}

/** Accept-Language 의 가장 선호하는 언어 태그 */
export function firstAcceptLanguage(header: string | null | undefined): string | null {
  if (!header) return null;
  const tags = header.split(",").map((part, i) => {
    const [tag, ...ps] = part.trim().split(";");
    const q = ps.map(p => p.trim()).find(p => p.startsWith("q="));
    return { tag: tag.trim(), q: q ? Number(q.slice(2)) : 1, i };
  }).filter(x => x.tag && x.tag !== "*" && Number.isFinite(x.q) && x.q > 0);
  tags.sort((a, b) => b.q - a.q || a.i - b.i);
  return tags[0]?.tag ?? null;
}

/** 쿠키 헤더에서 값 하나 */
export function readCookie(header: string | null | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** Intl 로케일 — 숫자·날짜 포맷용 */
export const intlLocale = (lang: Lang) => (lang === "ko" ? "ko-KR" : "en-US");

/** "3시간 전" / "3h ago". tsSec 이 없으면 빈 문자열. */
export function timeAgo(lang: Lang, tsSec: number | null | undefined, nowSec = Date.now() / 1000): string {
  if (!tsSec) return "";
  const s = nowSec - tsSec;
  if (s < 3600) return translate(lang, "ago.min", { n: Math.max(1, Math.round(s / 60)) });
  if (s < 86400) return translate(lang, "ago.hour", { n: Math.round(s / 3600) });
  return translate(lang, "ago.day", { n: Math.round(s / 86400) });
}

/** 정수 천 단위 구분 (부호 유지) */
export const fmtInt = (lang: Lang, n: number) => n.toLocaleString(intlLocale(lang));

/** 서버가 한국어 오류 문구를 주면 영어 화면에선 HTTP 상태만 보인다. */
export function errText(lang: Lang, msg: unknown, status?: number): string {
  const s = msg == null ? "" : String(msg);
  if (lang === "en" && (!s || /[가-힣]/.test(s))) return status ? `HTTP ${status}` : "error";
  return s || (status ? `HTTP ${status}` : "error");
}

/**
 * 테마 이름 (#85). 서버(upstream.THEMES)는 한국어 이름을 키로 내려 보낸다 — 영어 화면에선 여기서 바꾼다.
 * 모르는 테마는 그대로 보인다.
 */
export const THEME_EN: Record<string, string> = {
  "반도체": "Semiconductors",
  "우주": "Space",
  "바이오/제약": "Biotech/Pharma",
  "에너지/자원": "Energy/Resources",
  "전기차/배터리": "EV/Batteries",
  "대마초": "Cannabis",
  "금융": "Financials",
  "암호화폐": "Crypto",
  "사이버보안": "Cybersecurity",
  "양자컴퓨팅": "Quantum computing",
  "로봇/드론": "Robotics/Drones",
  "미디어/엔터": "Media/Entertainment",
  "소비재/유통": "Consumer/Retail",
  "모빌리티/여행": "Mobility/Travel",
  "부동산": "Real estate",
  "헬스케어서비스": "Healthcare services",
  "기술/소프트웨어": "Tech/Software",
  "산업재/소재": "Industrials/Materials",
  "중국기업": "China stocks",
  "지수/섹터 ETF": "Index/Sector ETFs",
  "채권/현금성 ETF": "Bond/Cash ETFs",
  "국가 ETF": "Country ETFs",
  "레이어1": "Layer 1",
  "밈코인": "Memecoins",
  "디파이": "DeFi",
  "스테이블코인": "Stablecoins",
  "래핑·실물연동 토큰": "Wrapped/RWA tokens",
  "AI코인": "AI coins",
};
export const themeLabel = (lang: Lang, theme: string) => (lang === "en" ? THEME_EN[theme] ?? theme : theme);

/**
 * SEC 재무 기간 라벨(upstream.periodLabel — "연간 · 2025-09 결산", "3개월 · ~2025-09", "~2025-09")을
 * 화면 언어로. 모르는 모양은 그대로.
 */
export function periodLabel(lang: Lang, s: string): string {
  if (lang === "ko") return s;
  let m = /^연간 · (\d{4}-\d{2}) 결산$/.exec(s);
  if (m) return translate(lang, "fund.annual", { ym: m[1] });
  m = /^(\d+)개월 · ~(\d{4}-\d{2})$/.exec(s);
  if (m) return translate(lang, "fund.months", { n: m[1], ym: m[2] });
  return s;
}
