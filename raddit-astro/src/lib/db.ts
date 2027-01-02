/**
 * 이력 저장소 (#112) — 언급·시세 스냅샷을 담는 SQLite 파일.
 *
 * 저장소를 아는 유일한 파일이다. 다른 모듈은 "행을 넣는다"만 알고 파일 경로도
 * SQLite도 모른다. 나중에 다른 엔진으로 갈아타도 여기만 바뀐다.
 *
 * 원칙: **앱을 죽이지 않는다.** 수집기는 부가 기능이므로, 볼륨이 없거나 경로에
 * 쓸 수 없으면 조용히 비활성화되고 raddit 본체는 정상 동작해야 한다. 그래서
 * 열기 실패는 예외가 아니라 null 이다.
 *
 * 의존성을 늘리지 않으려고 Node 내장 node:sqlite 를 쓴다 (**Node 22.13+** — 22.5 에서
 * 들어왔지만 22.13 전까지는 --experimental-sqlite 플래그가 필요했다).
 */

// 타입만 가져온다 — 컴파일 시 지워지므로 런타임에 node:sqlite 가 없어도 안전하다.
import type { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface SqliteModule {
  DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => DatabaseSync;
}

/**
 * node:sqlite 를 런타임에 불러온다. **없으면 null 이고 던지지 않는다.**
 *
 * 정적 `import { DatabaseSync } from "node:sqlite"` 를 쓰면 안 된다. 이 모듈은
 * db.ts → history.ts → middleware.ts 로 이어지고 미들웨어는 모든 요청에서 돌기
 * 때문에, 임포트가 실패하면 수집기만 꺼지는 게 아니라 **사이트 전체가 500** 이 된다.
 * Node 22.13 미만에서는 --experimental-sqlite 없이 이 모듈을 부르면 실제로 던진다.
 */
export function loadSqlite(): SqliteModule | null {
  try {
    return createRequire(import.meta.url)("node:sqlite") as SqliteModule;
  } catch {
    return null;
  }
}

const DEFAULT_PATH = "./data/raddit.db";

/**
 * 스키마. 마이그레이션 도구는 두지 않는다 — 테이블 두 개짜리에는 과하다.
 * 컬럼이 늘면 여기와 ADDED_COLUMNS(아래 migrate) 양쪽에 한 줄씩 추가한다.
 *
 * PK 가 (ts, ticker) 인 이유: INSERT OR REPLACE 가 같은 시각·같은 종목을 덮으므로
 * 수집이 두 번 돌아도 행이 늘지 않는다. 인덱스는 반대 순서로 하나 더 두는데,
 * 백테스트 질의가 "이 종목의 시계열"이라 그 방향으로 훑기 때문이다.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS mention_snap (
  ts               INTEGER NOT NULL,
  ticker           TEXT    NOT NULL,
  rank             INTEGER NOT NULL,
  mentions         INTEGER NOT NULL,
  upvotes          INTEGER,
  mentions_24h_ago INTEGER,
  rank_24h_ago     INTEGER,
  PRIMARY KEY (ts, ticker)
);

-- ApeWisdom 이 아닌 출처의 언급 (mentionSource.ts). 세는 방식이 달라 mention_snap 과 섞지 않는다.
CREATE TABLE IF NOT EXISTS mention_alt_snap (
  source   TEXT    NOT NULL,   -- 'tradestie' = r/wallstreetbets 댓글 오늘 누적, 상위 50
  ts       INTEGER NOT NULL,
  ticker   TEXT    NOT NULL,
  rank     INTEGER NOT NULL,
  mentions INTEGER NOT NULL,
  PRIMARY KEY (source, ts, ticker)
);

CREATE TABLE IF NOT EXISTS quote_snap (
  ts             INTEGER NOT NULL,
  ticker         TEXT    NOT NULL,
  price          REAL,
  day_change_pct REAL,
  volume         INTEGER,
  avg_vol_10d    INTEGER,
  market_state   TEXT,
  -- 호가. 체결 모델용 — 현재가로 사고 팔았다고 가정하면 실재하지 않는 스프레드가
  -- 수익으로 잡힌다. 소급해서 구할 수 없으므로 처음부터 같이 쌓는다.
  bid            REAL,
  ask            REAL,
  bid_size       INTEGER,
  ask_size       INTEGER,
  -- 장외가 (N7). market_state 에 맞는 세션 가격: PRE=프리, POST·POSTPOST·CLOSED=애프터,
  -- OVERNIGHT=야간(야후 기준 Blue Ocean ATS 체결가). 체결이 없으면 NULL. 소급 불가라 바로 쌓는다.
  ext_price      REAL,
  PRIMARY KEY (ts, ticker)
);

CREATE INDEX IF NOT EXISTS idx_mention_ticker ON mention_snap(ticker, ts);
CREATE INDEX IF NOT EXISTS idx_quote_ticker   ON quote_snap(ticker, ts);

-- 언급 급증 신호 이벤트 (#128). 재배포해도 신호 이력이 남게 한다.
-- 같은 종목·같은 단계는 UTC 하루에 한 번만 — 단계가 바뀌면 전이 이벤트로 한 번 더 남는다.
CREATE TABLE IF NOT EXISTS signal_event (
  id           INTEGER PRIMARY KEY,
  ticker       TEXT    NOT NULL,
  kind         TEXT    NOT NULL,   -- 'surge' | 'stage_change' | 'price_only'
  stage        TEXT    NOT NULL,   -- 'early' | 'active' | 'down' | 'unrelated'
  level        TEXT,               -- 'strong' | 'surge' | 'watch'
  detected_at  INTEGER NOT NULL,   -- epoch sec
  detected_day INTEGER GENERATED ALWAYS AS (detected_at / 86400) VIRTUAL,
  mentions     INTEGER,
  baseline     REAL,
  baseline_src TEXT,
  ratio        REAL,
  price        REAL,
  p1           REAL,
  p5           REAL,
  market_state TEXT,
  news         TEXT,
  news_title   TEXT,
  news_url     TEXT,
  UNIQUE (ticker, stage, detected_day)
);
CREATE INDEX IF NOT EXISTS idx_signal_event_at ON signal_event(detected_at);

-- 방문 집계 (visits.ts). IP·쿠키는 남기지 않는다. visitor 는 그날 소금으로 만든 해시라
-- 같은 날 안에서만 같은 사람으로 묶이고 날짜를 넘으면 이어지지 않는다.
CREATE TABLE IF NOT EXISTS page_view (
  id         INTEGER PRIMARY KEY,
  ts         INTEGER NOT NULL,   -- epoch sec
  day        TEXT    NOT NULL,   -- UTC 'YYYY-MM-DD'
  path       TEXT    NOT NULL,
  ref_host   TEXT,               -- 외부 리퍼러의 호스트만 (자기 사이트면 NULL)
  utm_source TEXT,
  visitor    TEXT    NOT NULL,
  lang       TEXT,               -- 보여 준 화면 언어 'ko' | 'en'
  device     TEXT                -- 'desktop' | 'mobile' | 'tablet'
);
CREATE INDEX IF NOT EXISTS idx_page_view_day ON page_view(day);

-- 주요 동작 (visits.ts trackEvent). 종목 열기·탭 전환·차트 기간·공유. visitor 는 page_view 와 같은 해시
CREATE TABLE IF NOT EXISTS ui_event (
  id      INTEGER PRIMARY KEY,
  ts      INTEGER NOT NULL,   -- epoch sec
  day     TEXT    NOT NULL,   -- UTC 'YYYY-MM-DD'
  name    TEXT    NOT NULL,   -- 'ticker_open' | 'tab' | 'range' | 'share'
  value   TEXT    NOT NULL,
  visitor TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ui_event_day ON ui_event(day, name);

-- 의견 (feedback.ts). ip_hash 는 속도 제한에만 쓰고, 날이 바뀌면 NULL 로 지운다
CREATE TABLE IF NOT EXISTS feedback (
  id      INTEGER PRIMARY KEY,
  ts      INTEGER NOT NULL,   -- epoch sec
  day     TEXT    NOT NULL,   -- UTC 'YYYY-MM-DD'
  kind    TEXT    NOT NULL,   -- 'useful' | 'confusing' | 'bug' | 'feature'
  message TEXT    NOT NULL,
  email   TEXT,               -- 답장을 원할 때만 직접 적은 값
  screen  TEXT,               -- 'list' | 'grid' | 'signals' | 'detail:TICKER'
  lang    TEXT,
  device  TEXT,
  ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_feedback_day ON feedback(day);

-- 그날의 소금. 날이 바뀌면 지난 행을 지운다 — 지난 해시를 IP 로 되돌릴 수 없게.
CREATE TABLE IF NOT EXISTS visit_salt (
  day  TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);

-- 오너 로그인 세션 (owner.ts). 토큰 원문은 두지 않는다. password_id 는 비밀번호 해시의 해시 — 바꾸면 옛 세션이 끊긴다
CREATE TABLE IF NOT EXISTS owner_session (
  token_hash  TEXT PRIMARY KEY,
  password_id TEXT    NOT NULL,
  expires_at  INTEGER NOT NULL   -- epoch sec
);
`;

/**
 * 기존 DB 에 나중에 생긴 칼럼을 붙인다. CREATE TABLE IF NOT EXISTS 는 있는 테이블을 건드리지
 * 않으므로 칼럼 추가는 여기서 한다. ADD COLUMN 은 SQLite 에서 메타데이터만 바꾸므로(행 재작성
 * 없음) 큰 DB 에서도 즉시 끝나고, 기존 행의 새 칼럼은 NULL 이다. 이미 있으면 건너뛴다.
 */
const ADDED_COLUMNS: Array<{ table: string; column: string; type: string }> = [
  { table: "quote_snap", column: "ext_price", type: "REAL" },
  { table: "page_view", column: "lang", type: "TEXT" },
  { table: "page_view", column: "device", type: "TEXT" },
];

export function migrate(handle: DatabaseSync): void {
  for (const { table, column, type } of ADDED_COLUMNS) {
    const cols = (handle.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name);
    if (!cols.includes(column)) handle.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

let db: DatabaseSync | null = null;
/** 한 번 실패하면 기억한다 — 매 주기 재시도하며 로그를 채우지 않게. */
let openFailed = false;

/**
 * 저장소 핸들. 열 수 없으면 null 을 돌려주고 던지지 않는다.
 *
 * loader 는 테스트가 "node:sqlite 가 없는 런타임"을 재현하려고 갈아끼운다.
 */
export function getDb(loader: () => SqliteModule | null = loadSqlite): DatabaseSync | null {
  if (db) return db;
  if (openFailed) return null;

  const sqlite = loader();
  if (!sqlite) {
    openFailed = true;
    console.warn(
      "[history] node:sqlite 를 쓸 수 없어 이력 수집을 건너뜁니다. " +
      "Node 22.13 이상이 필요합니다 (그 미만은 --experimental-sqlite 플래그 요구).",
    );
    return null;
  }

  const path = process.env.RADDIT_DB_PATH || DEFAULT_PATH;
  try {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const handle = new sqlite.DatabaseSync(path);
    // 수집이 도는 동안에도 읽기가 막히지 않게. :memory: 는 WAL 을 지원하지 않는다.
    if (path !== ":memory:") handle.exec("PRAGMA journal_mode = WAL");
    // 백필 작업(raddit-reddit/backfill.py, #199)이 같은 파일에 쓴다 — 쓰기 잠금이 겹치면 바로 실패하지 말고 기다린다
    handle.exec("PRAGMA busy_timeout = 5000");
    handle.exec(SCHEMA);
    migrate(handle);
    db = handle;
    return db;
  } catch (e) {
    openFailed = true;
    console.warn(`[history] 저장소를 열 수 없어 이력 수집을 건너뜁니다 (${path}):`,
      e instanceof Error ? e.message : e);
    return null;
  }
}

/** 읽기 전용 핸들 캐시 — 경로별 1개. */
const readOnly = new Map<string, DatabaseSync | null>();

/**
 * 다른 환경의 이력 DB 를 읽기 전용으로 연다 (D11 — dev 가 prod 이력으로 기준선을 낼 때).
 * 스키마를 만들지 않고 쓰지도 않는다. 열 수 없으면 null 이고 실패를 기억한다.
 */
export function openReadOnly(path: string, loader: () => SqliteModule | null = loadSqlite): DatabaseSync | null {
  if (readOnly.has(path)) return readOnly.get(path) ?? null;
  const sqlite = loader();
  let handle: DatabaseSync | null = null;
  if (sqlite) {
    try {
      handle = new sqlite.DatabaseSync(path, { readOnly: true });
    } catch (e) {
      console.warn(`[history] 읽기 전용 이력 DB 를 열 수 없습니다 (${path}):`, e instanceof Error ? e.message : e);
    }
  }
  readOnly.set(path, handle);
  return handle;
}

export function isDbReady(loader: () => SqliteModule | null = loadSqlite): boolean {
  return getDb(loader) != null;
}

/** 핸들을 닫고 상태를 초기화한다 (테스트 · 종료 시). */
export function closeDb(): void {
  try { db?.close(); } catch { /* 이미 닫혔으면 무시 */ }
  db = null;
  openFailed = false;
  for (const h of readOnly.values()) { try { h?.close(); } catch { /* 무시 */ } }
  readOnly.clear();
}
