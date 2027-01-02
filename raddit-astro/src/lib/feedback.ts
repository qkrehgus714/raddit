/**
 * 의견 버튼 저장소 (#240) — 외부 서비스 없이 이력 DB 의 feedback 테이블에 넣는다.
 *
 * 개인정보는 최소로: IP 원문은 남기지 않고 그날 소금으로 만든 해시만 속도 제한에 쓰며, 날이 바뀌면
 * 그 해시도 지운다. 이메일은 답장을 원하는 사람이 직접 적은 경우에만 남는다.
 * 읽기는 로그인한 오너만 — /owner (owner.ts) 또는 서버 SSH 로 scripts/visit-stats.mjs.
 */
import type { DatabaseSync } from "node:sqlite";
import { deviceOf, ipHash, utcDay } from "./visits";
import { FEEDBACK_KINDS, FEEDBACK_MAX, FEEDBACK_MIN, isEmail } from "./feedbackRules";

export type FeedbackResult = "ok" | "bad_kind" | "bad_message" | "bad_email" | "rate_limited";

/** 한 IP 10분 3건·하루 10건, 전체 하루 300건 — 넘으면 받지 않는다. */
const PER_10MIN = 3, PER_DAY = 10, TOTAL_DAY = 300;

const SCREEN_RE = /^(list|grid|signals|detail:[A-Z0-9.\-]{1,12})$/;

/** 줄바꿈만 남기고 제어 문자·글자 방향 문자를 지운다 — 터미널에서 읽을 때 화면을 조작하지 못하게. 이모지 결합자(ZWJ)는 둔다. */
function clean(s: string): string {
  return s.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n]|\p{Cs}|\p{Bidi_Control}/gu, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** 의견 한 건을 검사하고 저장한다. DB 오류는 그대로 던진다 — 보낸 사람에게 실패를 알려야 한다. */
export function saveFeedback(
  db: DatabaseSync,
  body: Record<string, unknown>,
  req: { headers: Headers; clientAddress: string },
  nowSec = Math.floor(Date.now() / 1000),
): FeedbackResult {
  // 허니팟: 사람에게 안 보이는 칸이 차 있으면 봇이다. 성공한 척하고 버린다.
  if (body.website) return "ok";

  const kind = body.kind;
  if (typeof kind !== "string" || !(FEEDBACK_KINDS as readonly string[]).includes(kind)) return "bad_kind";
  const message = typeof body.message === "string" ? clean(body.message) : "";
  if (message.length < FEEDBACK_MIN || message.length > FEEDBACK_MAX) return "bad_message";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (email && !isEmail(email)) return "bad_email";

  const day = utcDay(nowSec);
  const ip = ipHash(db, day, req.headers, req.clientAddress);
  db.prepare("UPDATE feedback SET ip_hash = NULL WHERE day <> ? AND ip_hash IS NOT NULL").run(day);
  const n = db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(ip_hash = ?), 0) AS mine,
      COALESCE(SUM(ip_hash = ? AND ts > ?), 0) AS recent
    FROM feedback WHERE day = ?`).get(ip, ip, nowSec - 600, day) as { total: number; mine: number; recent: number };
  if (n.recent >= PER_10MIN || n.mine >= PER_DAY || n.total >= TOTAL_DAY) return "rate_limited";

  const screen = typeof body.screen === "string" && SCREEN_RE.test(body.screen) ? body.screen : null;
  const lang = body.lang === "ko" || body.lang === "en" ? body.lang : null;
  db.prepare("INSERT INTO feedback (ts, day, kind, message, email, screen, lang, device, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(nowSec, day, kind, message, email || null, screen, lang, deviceOf(req.headers.get("user-agent") ?? ""), ip);
  return "ok";
}
