/**
 * 서버 쪽 시간 포맷 — 포맷터는 모듈에서 한 번만 만든다.
 *
 * `new Intl.DateTimeFormat(...)` 과 옵션을 준 `toLocale*String` 은 부를 때마다 ICU 포맷터를 새로
 * 만들고, 그 메모리는 V8 힙이 아니라 glibc 힙(네이티브)에 잡힌다. GC 가 풀어도 힙 꼭대기가
 * 내려오지 않아 RSS 로 남는다 — 신호 1회 계산이 etDay 를 5천 번 불러 130MB 를 남겼다(#172).
 */

const ET_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});
// toLocaleString("sv-SE", { timeZone }) 의 기본 구성요소(연월일 + 시분초)와 같다
const KST_DATETIME_FMT = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul",
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
});
// toLocaleTimeString("en-GB", { timeZone, hour12: false }) 와 같다
const KST_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Seoul", hour: "numeric", minute: "numeric", second: "numeric", hour12: false,
});

/** epoch sec → 미 동부 날짜(YYYY-MM-DD). 거래일 경계는 UTC 가 아니라 ET 자정이다. */
export function etDay(epochSec: number): string {
  return ET_DAY_FMT.format(new Date(epochSec * 1000));
}

/** 서울 시각 "YYYY-MM-DD HH:mm:ss" */
export function kstDateTime(d: Date = new Date()): string {
  return KST_DATETIME_FMT.format(d);
}

/** 서울 시각 "HH:mm:ss" */
export function kstTime(d: Date = new Date()): string {
  return KST_TIME_FMT.format(d);
}
