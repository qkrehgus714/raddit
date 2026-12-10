/**
 * 링크 미리보기 (#209). 크롤러는 상대 경로를 풀지 않는 곳이 있어 운영 대표 주소의 절대 URL 을 쓴다.
 * 이미지 원본은 public/og.png (1200x630, 언급 지도 캡처 + 이름 + 영어 소개). 개발 사이트도 같은
 * 운영 URL 을 가리킨다 — 개발 사이트는 basic_auth 라 크롤러가 어차피 읽지 못한다.
 */
export const SITE_URL = "https://raddit-app.duckdns.org";

export const OG_IMAGE = {
  url: `${SITE_URL}/og.png`,
  width: 1200,
  height: 630,
  alt: "raddit — map of penny stocks by Reddit mentions now vs. their usual level",
} as const;
