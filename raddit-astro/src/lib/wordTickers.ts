/**
 * 단어형 티커 — 일반 단어·약어와 겹쳐 잘못 집계되기 쉬운 것들 (D6: 제외가 아니라 꼬리표 + 강 등급 금지).
 * 신호 판정(signals.ts SIGNAL.WORD_TICKERS)과 화면 꼬리표가 이 한 목록을 쓴다 (B3).
 * signals.ts 는 서버 전용(node:sqlite)이라 화면이 가져올 수 있게 목록만 여기 둔다.
 *
 * 실제 종목일 수도 있다(PR = Permian Resources, IQ = iQIYI, API = Agora) — 그래서 숨기지 않고 꼬리표만 단다.
 * 실제 종목 이야기가 대부분인 MU(마이크론)·CAT(캐터필러)·RR(리치텍 로보틱스)·D(도미니언)는 넣지 않는다.
 * 근거: 12-03 실측 상위권, raddit-reddit 주석 예시, 예전 대시보드 FALSE_POSITIVE 목록, 12-14 지도 상위(DTE·AAA).
 */
export const WORD_TICKERS: ReadonlySet<string> = new Set([
  // 12-03 실측 상위권 · raddit-reddit 주석
  "IT", "ES", "YOU", "PR", "AGI", "ARR", "AM", "GOAT", "TIL", "ALL", "ONE", "ON", "SO",
  "BIG", "RUN", "LOVE", "DD", "CEO", "EV", "AI", "OPEN", "NOW", "IQ",
  // 예전 대시보드 FALSE_POSITIVE 에만 있던 약어
  "EU", "LINK", "DC", "API", "LOT", "MA", "GL", "IP", "GO", "AN", "BE",
  // 12-14 지도 상위 — DTE(옵션 만기까지 남은 일수), AAA(신용등급)
  "DTE", "AAA",
]);
