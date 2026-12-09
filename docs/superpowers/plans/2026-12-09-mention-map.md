# 신호 탭 언급 지도 Implementation Plan ⚡️

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 신호 탭을 "평소 대비 레딧 언급" 로그 산점도(언급 지도)로 바꾸고, 최근 72시간을 재생하며 정시마다 한 칸 움직이게 한다.

**Architecture:** 서버는 이력 DB(`mention_snap`)에서 시간별 언급·평소·순위·판정 등급을 계산해 압축 JSON 하나로 내려준다(`/api/mention-history`, 최신 ts 가 같으면 캐시 재사용). 클라이언트는 Solid 컴포넌트 `SignalMap` 이 SVG 로 지도를 그리고, 별도 모듈 `mapPlayer` 가 재생 위치·보간·파동 상태를 계산한다. 가격은 기존 `/api/signals`·`/api/spark`·상세 모달을 재사용해 "참고"로만 보인다.

**Tech Stack:** Astro 7 + SolidJS 1.9, node:sqlite (읽기 전용 경로 지원), lightweight-charts 5, vitest.

**Spec:** 오너 결정(2026-12-09, 코디네이터 task_12a6babb44b6) + 시안 `design-review-2026-12/mockups/b-map-live.html` + 진단 `design-review-2026-12.md` §2 (워크스페이스, 미커밋 참고 자료).

## Global Constraints

- 판정식은 서버 그대로: ratio = (M+2)/(B+2), 등급 strong(20,10,5)·surge(10,8,3)·watch(5,4,3), 히스테리시스 ratio≥2 이고 M≥하한×0.7. 기준선 = [t−7일, t−24시간) 스냅샷 평균, 스냅샷 48개 미만이면 mentions_24h_ago. `signals.ts` 의 `judgeSurge`·`holdLevel`·`SIGNAL` 을 import 해서 쓰고 복제하지 않는다.
- 이력 DB 는 `RADDIT_HISTORY_DB_PATH`(읽기 전용) 또는 자기 DB — `signals.ts` 의 `historyDb()` 를 재사용. **쓰기 쿼리 금지.**
- 응답 크기: 종목 상한 60, 프레임 72, 평소는 소수 1자리. 캐시는 응답 1개(최신 ts 키).
- 지도에 그리는 종목: 72시간 중 최대 언급 ≥ 5 인 종목만.
- 등락색(적·청)은 가격 등락에만. 언급·배수·순위에는 accent 하나.
- 단계 이름: early=언급 먼저, active=가격 동반, down=가격 반대. 매수·예측으로 읽히는 문구 금지.
- `prefers-reduced-motion: reduce` → 자동 재생·보간·꼬리·파동 없음, 마지막 시각 정지 화면. `document.hidden` 이면 rAF 루프 정지.

## Review Focus

- 이력 DB 가 없거나(로컬·첫 배포) 스냅샷이 0~1개일 때 → API 는 200 + 빈 frames, 화면은 "이력이 아직 없습니다". (Task 1 테스트)
- 72시간 중간에 수집이 빠진 시각(스냅샷 공백) → 프레임은 실제 있는 ts 만, 시각 라벨이 건너뛴다. (Task 1 테스트)
- 평소 0인 종목(B=0) → 로그 축 왼쪽 끝(0.2)으로 붙여 그림, 계산 NaN 없음. (Task 3 테스트)
- 정시 갱신 응답이 같은 마지막 ts 이거나 2칸 이상 건너뛴 경우 → 같으면 아무것도 안 함, 건너뛰면 애니메이션 없이 점프. (Task 4 테스트)
- 신호 0건인 시각 → 목록에 "이 시각엔 ×3 을 넘은 종목이 없습니다". (Task 3)

---

### Task 1: 이력 조회 API (PR 1 · `feat/mention-history-api`)

**Files:**
- Create: `raddit-astro/src/lib/mentionHistory.ts`, `raddit-astro/src/lib/mentionHistory.test.ts`, `raddit-astro/src/pages/api/mention-history.ts`
- Modify: `raddit-astro/src/lib/signals.ts` (`historyDb` export)

**Interfaces:**
- Produces:
  ```ts
  interface MentionHistory {
    frames: number[];                       // 시간 스냅샷 ts(초), 오름차순, ≤72
    baseline: Array<["7d" | "24h", number]>; // 프레임별 기준선 모드·창 안 스냅샷 수
    tickers: string[];                      // ≤60
    m: Record<string, (number | null)[]>;   // 지금 언급, 목록에 없던 시각 null
    b: Record<string, (number | null)[]>;   // 평소(소수 1자리)
    r: Record<string, (number | null)[]>;   // 레딧 순위
    lv: Record<string, string>;             // 프레임별 등급 1글자: s=strong u=surge w=watch -=없음
    K: number;
  }
  buildMentionHistory(db: DatabaseSync, opts?: { frames?: number; maxTickers?: number; minPeak?: number }): MentionHistory
  getMentionHistory(): MentionHistory   // historyDb() + MAX(ts) 키 캐시, DB 없으면 빈 결과
  GET /api/mention-history → jsonCached(payload, 300, 600)
  ```

- [ ] Step 1: 테스트 — 인메모리 DB 에 `saveMentionSnap` 으로 스냅샷을 넣고:
  `frames 는 최근 72개만 오름차순`, `스냅샷 48개 미만 구간은 mentions_24h_ago 를 평소로`,
  `48개 이상이면 [t−7d,t−24h) 평균 (목록에 없던 시각 0)`, `lv 는 holdLevel 히스테리시스와 같다`,
  `최대 언급 5 미만 종목 제외 · 60 상한(신호였던 종목 우선, 다음 최대 언급 순)`, `DB 없음 → 빈 frames`,
  `중간 공백 시각은 frames 에서 빠진다`, `같은 MAX(ts)면 캐시 재사용(prepare 호출 수로 확인)`.
- [ ] Step 2: 실패 확인 `npx vitest run src/lib/mentionHistory.test.ts`
- [ ] Step 3: 구현 — 후보 선정은 `GROUP BY ticker HAVING MAX(mentions)>=?` 한 쿼리, 기준선은 프레임마다 `SUM(mentions) ... ticker IN (후보) GROUP BY ticker` (행 배열을 메모리에 들지 않는다).
- [ ] Step 4: 통과 확인 + `npm test` + `npm run build`
- [ ] Step 5: 커밋 `feat(api): 언급 지도용 72시간 이력 조회 API 추가`

### Task 2: 진단 버그 (PR 2 · `fix/signal-tab-bugs`, dev 기준 독립)

**Files:** Modify `raddit-astro/src/lib/upstream.ts`(이름 엔티티 디코드 이동), `raddit-astro/src/lib/signals.ts`, `raddit-astro/src/components/Dashboard.tsx`, `raddit-astro/src/layouts/Layout.astro`; Test `raddit-astro/src/lib/upstream.mentions.test.ts`, `raddit-astro/src/lib/format.test.ts`(Create)

- [ ] `fetchMentions` 결과 name 의 HTML 엔티티 디코드 — 테스트 `S&amp;P → S&P` (목록·신호 공통)
- [ ] `lib/format.ts`(Create): `fmtPrice`, `fmtVol` 이동 + 테스트 `fmtVol(9191500) === "9.2M"`; 상세 차트는 전역 `localization.priceFormatter` 대신 캔들 시리즈 `priceFormat: {type:"custom", formatter: fmtPrice}`, 거래량은 `{type:"custom", formatter: fmtVol}`
- [ ] 신호 탭에서 목록용 타일(스캔·필터 통과·최고 급등·최다 언급) 숨김
- [ ] 신호에서 연 상세: "상위 목록에 없는 종목" 대신 신호 행의 언급·평소·배수·순위, 가격은 "정규장 $x · 야간 $y(참고)"로 세션을 밝혀 표기. 신호 행 가격에도 세션 표기
- [ ] 단계 라벨 이모지 신호등 → 말(언급 먼저/가격 동반/가격 반대), 순위변동 배지는 등락색 대신 중립색
- [ ] 모바일 ≤640px: 목록 표는 핵심 열(종목·현재가·등락·언급)만, 가로 스크롤 없이
- [ ] 커밋 `fix(ui): 신호 탭 진단 버그 정리`

### Task 3: 정적 언급 지도 (PR 3 · `feat/mention-map`, Task 1 위에 쌓음)

**Files:** Create `raddit-astro/src/lib/mentionMap.ts`(좌표·곡선·라벨 배치 순수 함수) + test, `raddit-astro/src/components/SignalMap.tsx`; Modify `Dashboard.tsx`(신호 뷰 교체), `Layout.astro`(스타일)

**Interfaces:**
- Produces (`mentionMap.ts`):
  ```ts
  makeScale(dom: {bMax:number; mMax:number}, box: {W:number; H:number; pad:{l:number;r:number;t:number;b:number}}): { x(b:number):number; y(m:number):number; X0:number; X1:number; Y0:number; Y1:number }
  ratioCurve(k: number, K: number, s: Scale, steps?: number): Array<[number, number]>   // (M+K)/(B+K)=k
  placeLabels(pts: Array<{id:string; x:number; y:number; r:number; prio:number}>, box): Map<string, {x:number; y:number} | null>  // 겹치면 우선순위 낮은 쪽 숨김(null) 또는 위·아래로 이동
  ```
- Consumes: `MentionHistory` (Task 1)

- [ ] 테스트: `B=0 → x(0)=x(0.2)` (NaN 없음), `ratioCurve(3) 위 점의 (M+2)/(B+2) ≥ 3`, `placeLabels 결과 박스가 서로 겹치지 않는다`, `390 폭에서 라벨 수 상한`
- [ ] `SignalMap`: 지도(SVG) + 오른쪽 목록(신호 종목, 배수순) + 선택 상세(72h 언급·평소·×3 그래프, 가격 참고 미니 차트 = 기존 `mountMiniChart`, "상세 차트·지표" 버튼 = 기존 `openDetail`). 모바일 ≤640px 은 지도 → 목록 → 하단 시트.
- [ ] 이력이 비면 "이력이 아직 없습니다", 신호 0건 문구, 로딩 스켈레톤
- [ ] 커밋 `feat(ui): 신호 탭을 언급 지도로 교체`

### Task 4: 재생·실시간 애니메이션 (PR 4 · `feat/mention-map-motion`, Task 3 위)

**Files:** Create `raddit-astro/src/lib/mapPlayer.ts` + test; Modify `SignalMap.tsx`

**Interfaces:**
- Produces:
  ```ts
  interface PlayerState { pos: number; playing: boolean; speed: 0.5|1|2|4; reduced: boolean; follow: boolean }
  advance(s: PlayerState, dtSec: number, n: number, secPerFrame?: number /*1.1*/): PlayerState
  interp(a: [number,number]|null, b: [number,number]|null, f: number): { p: [number,number] | null; opacity: number }
  crossings(lv: Record<string,string>, from: number, to: number): string[]   // to===from+1 일 때만, w 아닌 등급으로 새로 들어온 종목
  mergeUpdate(old: MentionHistory, next: MentionHistory): { data: MentionHistory; step: "none" | "one" | "jump" }
  ```
- [ ] 테스트: `advance 는 끝에서 멈추고 playing=false`, `reduced 면 pos 정수 고정`, `interp 한쪽 null → 페이드`, `crossings 는 2칸 점프엔 빈 배열`, `mergeUpdate: 같은 마지막 ts → none, 한 시간 뒤 → one, 그 이상 → jump`
- [ ] 컨트롤(재생·일시정지·속도·슬라이더·시각), 6시간 꼬리, 파동·목록 강조, NEW 페이드인, 카운트업. 정시+5분마다 재조회 → `mergeUpdate` 가 one 이고 follow(마지막 프레임 보는 중)면 한 칸 이동 애니메이션
- [ ] `matchMedia('(prefers-reduced-motion: reduce)')` 반영, `visibilitychange` 로 rAF 정지·재개, 타이머 onCleanup
- [ ] 커밋 `feat(ui): 언급 지도 72시간 재생과 정시 갱신 애니메이션`

### Task 5: 머지 후 확인

- [ ] 오너 머지 → dev 배포 후 `https://raddit-dev.43-200-205-8.sslip.io` 1440·390 캡처(재생 중·정지·reduced-motion·상세 시트), `/api/mention-history` 응답 크기 확인
