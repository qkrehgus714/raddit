/** 의견 양식 규칙 — 브라우저(Feedback.tsx)와 서버(feedback.ts)가 같이 쓴다. 서버 모듈을 들이지 않는다. */
export const FEEDBACK_KINDS = ["useful", "confusing", "bug", "feature"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_MIN = 2;
export const FEEDBACK_MAX = 500;

export const isEmail = (s: string) => s.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(s) && !/\p{C}/u.test(s);
