/**
 * 시장 배수 (B2, 2026-12-14 점검 보고서). 24시간 누적 언급은 평일에 높고 주말에 낮은데 평소(7일 평균)는
 * 요일을 섞은 값이라, 금요일엔 지도 종목 대부분이 ×1 을 넘고(중앙값 2.28) 일요일엔 거의 다 밑돈다(0.25).
 * 그래서 시장 전체가 같이 움직이는 몫이 신호로 잡히거나 진짜 급증이 묻혔다.
 *
 * 오너 결정 (가): 종목 배수를 그 시각 전체 종목 배수의 중앙값으로 나눈다. 구현은 평소에 이 값을 곱한
 * "시장 보정 평소"를 쓴다 — (M+K)/(B·f+K) 는 K 평활을 빼면 종목 배수 ÷ f 이고, 차이(M − B·f)·히스테리시스·
 * 지도 곡선·상세 ×3 선이 모두 같은 평소 하나로 맞는다.
 *
 * 이 파일은 화면에서도 쓸 수 있게 의존성이 없다. 이력 프레임별 값은 marketFactors.ts.
 */
export const MARKET = {
  /** 중앙값에 넣는 종목의 평소 하한 — 평소 0~1 인 소형주는 배수가 튀어 중앙값을 흔든다 */
  MIN_B: 5,
  /** 표본이 이보다 적으면 보정하지 않는다(1) — 수집 공백·콜드스타트 */
  MIN_N: 10,
  /** 수집 이상(한 시각에 목록이 비거나 겹침)으로 값이 튀어도 이 범위 안 */
  CLAMP: [0.25, 4] as const,
} as const;

/** pairs = [M, B] (그 시각 언급, 평소). 평소 ≥ MIN_B 인 종목 배수의 중앙값, 범위 CLAMP */
export function marketFactor(pairs: Iterable<readonly [number, number]>, K: number): number {
  const rs: number[] = [];
  for (const [m, b] of pairs) if (b >= MARKET.MIN_B) rs.push((m + K) / (b + K));
  if (rs.length < MARKET.MIN_N) return 1;
  rs.sort((a, b) => a - b);
  const mid = rs.length >> 1;
  const med = rs.length % 2 ? rs[mid] : (rs[mid - 1] + rs[mid]) / 2;
  return Math.min(MARKET.CLAMP[1], Math.max(MARKET.CLAMP[0], med));
}
