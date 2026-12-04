import { describe, expect, it } from "vitest";
import { judgeSpike, isMarketWindow, spikePrice, SPIKE } from "./spike";
import type { SpikeSnapshot } from "./spike";

/** now 기준 minAgo분 전 스냅샷 생성 헬퍼 */
const NOW = 1_800_000_000; // 임의 epoch sec
const snap = (
  minAgo: number, price: number, cumVol: number | null, state = "REGULAR",
  src: SpikeSnapshot["src"] = state === "PRE" ? "pre" : state === "REGULAR" ? "regular" : "post",
): SpikeSnapshot => ({ t: NOW - minAgo * 60, price, cumVol, state, src });

describe("judgeSpike — 정규장", () => {
  // 10일 평균 100만주 → 15분 기대 거래량 = 1_000_000/390*15 ≈ 38,462주
  const AVG = 1_000_000;

  it("가격 +3% 이상 AND 거래량 5배 이상 → 감지", () => {
    const v = judgeSpike([snap(15, 1.0, 500_000), snap(0, 1.04, 500_000 + 200_000)], AVG, NOW);
    expect(v).not.toBeNull();
    expect(v!.change_pct).toBeCloseTo(4, 5);
    expect(v!.vol_ratio).toBeGreaterThan(SPIKE.VOL_RATIO);
    expect(v!.market_state).toBe("REGULAR");
  });

  it("완만한 상승(+1%)은 거래량이 커도 미감지", () => {
    expect(judgeSpike([snap(15, 1.0, 0), snap(0, 1.01, 400_000)], AVG, NOW)).toBeNull();
  });

  it("거래량만 폭증(가격 보합)은 미감지", () => {
    expect(judgeSpike([snap(15, 1.0, 0), snap(0, 1.0, 400_000)], AVG, NOW)).toBeNull();
  });

  it("가격은 올랐지만 거래량 배율 미달이면 미감지", () => {
    expect(judgeSpike([snap(15, 1.0, 0), snap(0, 1.05, 10_000)], AVG, NOW)).toBeNull();
  });

  it("이력 10분 미만이면 미감지", () => {
    expect(judgeSpike([snap(5, 1.0, 0), snap(0, 1.1, 400_000)], AVG, NOW)).toBeNull();
  });

  it("누적거래량 감소(일자 리셋)면 vol_ratio 없음 → 미감지", () => {
    expect(judgeSpike([snap(15, 1.0, 900_000), snap(0, 1.05, 100)], AVG, NOW)).toBeNull();
  });
});

describe("judgeSpike — 장외·유동성", () => {
  it("장외 판정은 기본 OFF (D8) — 프리마켓 +20%도 미감지", () => {
    expect(SPIKE.EXT_ENABLED).toBe(false);
    expect(judgeSpike([snap(15, 2.0, null, "PRE"), snap(0, 2.4, null, "PRE")], 1_000_000, NOW)).toBeNull();
  });

  it("애프터마켓도 미감지", () => {
    expect(judgeSpike([snap(15, 2.0, null, "POST"), snap(0, 2.4, null, "POST")], 1_000_000, NOW)).toBeNull();
  });

  it("10일 평균 거래량 미달(초저유동성)은 무조건 미감지", () => {
    const v = judgeSpike(
      [snap(15, 1.0, 0, "REGULAR"), snap(0, 1.5, 400_000, "REGULAR")],
      SPIKE.MIN_AVG_VOL - 1, NOW);
    expect(v).toBeNull();
  });

  it("avg_vol_10d 미상(null)이면 미감지", () => {
    expect(judgeSpike([snap(15, 1.0, 0), snap(0, 1.5, 400_000)], null, NOW)).toBeNull();
  });
});

describe("judgeSpike — 기준점 일치 (A-6 #1)", () => {
  const AVG = 1_000_000;
  it("base 와 last 의 가격 출처가 다르면 판정하지 않는다", () => {
    // 같은 REGULAR 상태라도 출처가 다르면(장외가 → 정규가 전환) 비교 불가
    const v = judgeSpike(
      [snap(15, 1.0, 0, "REGULAR", "pre"), snap(0, 1.1, 400_000, "REGULAR", "regular")], AVG, NOW);
    expect(v).toBeNull();
  });

  it("base 와 last 의 세션 상태가 다르면 판정하지 않는다", () => {
    const v = judgeSpike(
      [snap(15, 1.0, 0, "PRE", "regular"), snap(0, 1.1, 400_000, "REGULAR", "regular")], AVG, NOW);
    expect(v).toBeNull();
  });

  it("창 안에서 출처가 같은 가장 오래된 스냅샷을 기준으로 삼는다", () => {
    const v = judgeSpike([
      snap(15, 0.5, 0, "PRE", "pre"),               // 세션이 달라 기준에서 제외
      snap(12, 1.0, 100_000, "REGULAR", "regular"),
      snap(0, 1.05, 400_000, "REGULAR", "regular"),
    ], AVG, NOW);
    expect(v).not.toBeNull();
    expect(v!.change_pct).toBeCloseTo(5, 5);
  });
});

describe("spikePrice — 판정 가격과 출처", () => {
  it("정규장은 정규가·regular", () => {
    expect(spikePrice({ price: 3, ext_price: 3.3, market_state: "REGULAR" }))
      .toEqual({ price: 3, src: "regular" });
  });
  it("프리마켓 장외가가 있으면 pre", () => {
    expect(spikePrice({ price: 3, ext_price: 3.3, market_state: "PRE" }))
      .toEqual({ price: 3.3, src: "pre" });
  });
  it("애프터 장외가가 있으면 post", () => {
    expect(spikePrice({ price: 3, ext_price: 2.9, market_state: "POST" }))
      .toEqual({ price: 2.9, src: "post" });
  });
  it("장외인데 장외가가 없으면 정규가·regular (출처를 숨기지 않는다)", () => {
    expect(spikePrice({ price: 3, ext_price: null, market_state: "PRE" }))
      .toEqual({ price: 3, src: "regular" });
  });
  it("가격이 없으면 null", () => {
    expect(spikePrice({ price: null, ext_price: null, market_state: "REGULAR" })).toBeNull();
  });
});

describe("isMarketWindow", () => {
  // ET 기준 검증 — Date는 UTC로 만든다. 2026-07-15는 수요일, EDT(UTC-4).
  it("평일 정규장(ET 10:00)은 true", () => {
    expect(isMarketWindow(new Date("2026-07-15T14:00:00Z"))).toBe(true);
  });
  it("평일 프리마켓(ET 4:30)은 true", () => {
    expect(isMarketWindow(new Date("2026-07-15T08:30:00Z"))).toBe(true);
  });
  it("평일 새벽(ET 3:00)은 false", () => {
    expect(isMarketWindow(new Date("2026-07-15T07:00:00Z"))).toBe(false);
  });
  it("평일 애프터 종료 후(ET 20:30)은 false", () => {
    expect(isMarketWindow(new Date("2026-07-16T00:30:00Z"))).toBe(false);
  });
  it("토요일(ET)은 false", () => {
    expect(isMarketWindow(new Date("2026-07-18T14:00:00Z"))).toBe(false);
  });
});

import { recordAlert, getAlerts, markAlerted, underCooldown, _resetSpikeState } from "./spike";
import type { SpikeAlert } from "./spike";

const mkAlert = (ticker: string, detectedAtMs: number): SpikeAlert => ({
  ticker, name: null, detected_at: Math.floor(detectedAtMs / 1000),
  price: 1, change_pct: 5, vol_ratio: 6, market_state: "REGULAR",
  news: "none", news_title: null, news_url: null, last_price: 1, since_pct: 0,
  hits: 1, last_detected_at: Math.floor(detectedAtMs / 1000),
});

describe("알림 이력 관리", () => {
  it("최신순으로 쌓이고 48시간 지난 건 제거", () => {
    _resetSpikeState();
    const now = Date.now();
    recordAlert(mkAlert("OLD", now - 49 * 3600_000), now);
    recordAlert(mkAlert("A", now - 3600_000), now);
    recordAlert(mkAlert("B", now), now);
    const { alerts } = getAlerts();
    expect(alerts.map(a => a.ticker)).toEqual(["B", "A"]);
  });

  it("최대 건수 초과 시 오래된 것부터 버림", () => {
    _resetSpikeState();
    const now = Date.now();
    // 실제 폴러처럼 시간순(오래된 것 먼저)으로 기록 — T204가 가장 오래됨
    for (let i = 204; i >= 0; i--) recordAlert(mkAlert(`T${i}`, now - i * 1000), now);
    expect(getAlerts().alerts.length).toBe(200);
    expect(getAlerts().alerts[0].ticker).toBe("T0"); // 가장 최근이 맨 앞
  });
});

describe("쿨다운", () => {
  it("markAlerted 후 60분 내 재감지 금지, 지나면 허용", () => {
    _resetSpikeState();
    const now = Date.now();
    expect(underCooldown("ABC", now)).toBe(false);
    markAlerted("ABC", now);
    expect(underCooldown("ABC", now + SPIKE.COOLDOWN_MS - 1)).toBe(true);
    expect(underCooldown("ABC", now + SPIKE.COOLDOWN_MS)).toBe(false);
    expect(underCooldown("XYZ", now)).toBe(false); // 다른 티커는 무관
  });
});

describe("하루 1행 (A-6 #4)", () => {
  // 2026-07-15 수요일 ET 10:00 = 14:00Z
  const T0 = Date.parse("2026-07-15T14:00:00Z");

  it("같은 ET 거래일의 재감지는 새 행이 아니라 기존 행을 갱신한다", () => {
    _resetSpikeState();
    recordAlert({ ...mkAlert("VGAS", T0), change_pct: 4 }, T0);
    const later = T0 + 2 * 3600_000;
    recordAlert({ ...mkAlert("VGAS", later), change_pct: 7, price: 2 }, later);
    recordAlert({ ...mkAlert("VGAS", later + 3600_000), change_pct: 5 }, later + 3600_000);
    const rows = getAlerts().alerts;
    expect(rows.length).toBe(1);
    expect(rows[0].hits).toBe(3);
    expect(rows[0].change_pct).toBe(7);              // 최고 변화율
    expect(rows[0].detected_at).toBe(Math.floor(T0 / 1000)); // 첫 감지 시각 유지
    expect(rows[0].last_detected_at).toBe(Math.floor((later + 3600_000) / 1000));
  });

  it("다음 ET 거래일이면 새 행", () => {
    _resetSpikeState();
    recordAlert(mkAlert("LAES", T0), T0);
    const next = T0 + 24 * 3600_000;
    recordAlert(mkAlert("LAES", next), next);
    expect(getAlerts().alerts.length).toBe(2);
  });

  it("ET 자정 경계: UTC 날짜가 같아도 ET 날짜가 다르면 별도 행", () => {
    _resetSpikeState();
    const a = Date.parse("2026-07-16T03:30:00Z"); // ET 7-15 23:30
    const b = Date.parse("2026-07-16T04:30:00Z"); // ET 7-16 00:30
    recordAlert(mkAlert("ABC", a), a);
    recordAlert(mkAlert("ABC", b), b);
    expect(getAlerts().alerts.length).toBe(2);
  });
});
