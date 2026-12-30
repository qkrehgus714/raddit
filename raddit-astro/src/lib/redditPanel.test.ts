import { describe, expect, it } from "vitest";
import { postsHealth } from "./postsHealth";
import { redditPanel, redditSearchUrl } from "./redditPanel";

/** 상세의 레딧 게시물 칸 문구 — 12-18 이후 수집이 멈췄는데 "최근 1개월 내 관련 게시물이 없습니다"로 단정하던 것 */
const T = Date.UTC(2026, 11, 17, 18, 6, 45) / 1000, H = 3600, D = 86_400;
const at = (sec: number) => postsHealth(T, (T + sec) * 1000);

describe("redditPanel", () => {
  it("정상: 지금 문구 그대로, 마지막 글 시각만 덧붙인다", () => {
    expect(redditPanel("ko", at(2 * H))).toEqual({
      title: "레딧 게시물 (최근 1개월)", note: "마지막 글 2시간 전", notice: "", empty: "최근 1개월 내 관련 게시물이 없습니다",
    });
    expect(redditPanel("en", at(2 * H))).toMatchObject({ title: "Reddit posts (last month)", note: "latest post 2h ago" });
  });
  it("멈춤: 언제까지 모았는지 밝히고 없다고 단정하지 않는다 (KO 는 KST)", () => {
    expect(redditPanel("ko", at(12 * D))).toEqual({
      title: "레딧 게시물 (12월 18일까지)", note: "",
      notice: "12월 18일 03:06 KST 이후 새 글을 받지 못하고 있습니다. 언급 횟수는 출처가 달라 영향이 없습니다.",
      empty: "최근 1개월 글 중 12월 18일까지 모은 것에는 없습니다. 그 뒤 글은 확인하지 못했습니다.",
    });
  });
  it("멈춤: 영어 화면은 ET 날짜", () => {
    expect(redditPanel("en", at(12 * D))).toEqual({
      title: "Reddit posts (through Dec 17)", note: "",
      notice: "No new posts received since Dec 17, 13:06 ET. Mention counts come from a different source and aren't affected.",
      empty: "None among the posts we collected through Dec 17. Posts after that haven't been checked.",
    });
  });
  it("멈춘 지 30일이 넘어 저장분이 다 지워졌으면 '없었다'고 말하지 않는다", () => {
    const p = redditPanel("ko", at(30 * D));
    expect(p.title).toBe("레딧 게시물");
    expect(p.notice).toContain("12월 18일 03:06 KST 이후");
    expect(p.empty).toBe("모아 둔 글은 보관 기간 30일이 지나 지워졌습니다.");
    expect(redditPanel("en", at(30 * D)).empty).toBe("The posts we had were deleted after the 30-day retention period.");
  });
  it("마지막 글 시각을 모르면 모른다고 한다", () => {
    for (const h of [postsHealth(null), null, undefined]) {
      expect(redditPanel("ko", h)).toEqual({
        title: "레딧 게시물", note: "", notice: "마지막 글이 언제 것인지 확인할 수 없습니다.", empty: "모아 둔 관련 게시물이 없습니다.",
      });
    }
  });
});

describe("redditSearchUrl — 레딧 최신순 검색", () => {
  it("종목 기호로 찾고 크립토는 원심볼만", () => {
    expect(redditSearchUrl("XRX")).toBe("https://www.reddit.com/search/?q=XRX&sort=new");
    expect(redditSearchUrl("BTC-USD")).toBe("https://www.reddit.com/search/?q=BTC&sort=new");
    expect(redditSearchUrl("BRK.B")).toBe("https://www.reddit.com/search/?q=BRK.B&sort=new");
  });
});
