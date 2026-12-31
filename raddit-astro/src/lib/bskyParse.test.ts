import { describe, expect, it } from "vitest";
import { cashtags, parseSymbols, readEvent } from "./bskyParse";

const listed = new Set(["NVDA", "F", "BRK.B", "SUI", "BTC", "MSTR", "AAPL", "COIN", "USD"]);
const NOW = Date.UTC(2026, 11, 31, 3);
const tags = (t: string) => cashtags(t, listed);
const raw = (o: object) => JSON.stringify({ did: "did:plc:abc", time_us: NOW * 1000, ...o });
const post = (text: string, createdAt = new Date(NOW).toISOString()) => raw({
  kind: "commit", commit: { rev: "1", operation: "create", collection: "app.bsky.feed.post", rkey: "3k", record: { $type: "app.bsky.feed.post", createdAt, text } },
});

describe("cashtags — 미국 상장 종목의 $표시만", () => {
  it("상장 종목만, 겹치면 한 번만", () => {
    expect(tags("$NVDA beats, $NVDA again, $F and $BRK.B. $ZZZZ no")).toEqual(["NVDA", "F", "BRK.B"]);
  });
  it("금액·소문자·기호 없는 단어·이어 쓴 글자는 세지 않는다", () => {
    expect(tags("$5B deal, $nvda, NVDA, US$F, $NVDAX, $F150, $AAPL_x")).toEqual([]);
  });
  it("문장 끝 마침표는 종목의 일부가 아니다", () => expect(tags("I like $F.")).toEqual(["F"]));
  it("코인이 확실한 표시는 같은 이름의 ETF 가 있어도 세지 않는다", () => expect(tags("$BTC to the moon $MSTR")).toEqual(["MSTR"]));
  it("겹치는 표시는 코인 이야기가 있는 글에서만 뺀다", () => {
    expect(tags("Sun Communities $SUI raises dividend")).toEqual(["SUI"]);
    expect(tags("$SUI token unlock")).toEqual([]);
    expect(tags("$SUI $SOL")).toEqual([]);
  });
  it("코인과 함께 말해지는 주식은 그대로 센다", () => expect(tags("$COIN lists a new crypto token")).toEqual(["COIN"]));
  it("통화 표시는 세지 않는다", () => expect(tags("100 $USD")).toEqual([]));
});

describe("readEvent", () => {
  it("$표시가 있는 새 글", () => {
    expect(readEvent(post("buy $NVDA"), listed)).toEqual({ kind: "post", us: NOW * 1000, did: "did:plc:abc", rkey: "3k", tickers: ["NVDA"] });
  });
  it("$표시가 없는 글도 받은 것으로는 센다 (본문을 다 풀지 않고)", () => {
    expect(readEvent(post("hello"), listed)).toEqual({ kind: "other", us: NOW * 1000, post: true });
  });
  it("오래전에 쓴 글을 옮겨 온 것은 종목을 세지 않는다", () => {
    expect(readEvent(post("buy $NVDA", "2024-12-09T10:44:58.000Z"), listed)).toEqual({ kind: "other", us: NOW * 1000, post: true });
  });
  it("글 삭제", () => {
    expect(readEvent(raw({ kind: "commit", commit: { rev: "1", operation: "delete", collection: "app.bsky.feed.post", rkey: "3k" } }), listed))
      .toEqual({ kind: "delete", us: NOW * 1000, did: "did:plc:abc", rkey: "3k" });
  });
  it("계정이 닫히면 지울 대상, 다시 열린 것은 아니다", () => {
    const acc = (active: boolean) => readEvent(raw({ kind: "account", account: { active, did: "did:plc:abc", seq: 1, status: active ? undefined : "deleted", time: "" } }), listed);
    expect(acc(false)).toEqual({ kind: "gone", us: NOW * 1000, did: "did:plc:abc" });
    expect(acc(true)).toEqual({ kind: "other", us: NOW * 1000, post: false });
  });
  it("못 읽는 메시지는 null", () => {
    expect(readEvent("{", listed)).toBeNull();
    expect(readEvent("{}", listed)).toBeNull();
  });
});

describe("parseSymbols — 나스닥 상장 목록", () => {
  const file = (rows: string[]) => ["Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue|Financial Status|CQS Symbol|NASDAQ Symbol|NextShares", ...rows, "File Creation Time: 1230202620:57|||||"].join("\r\n");
  it("시험용 종목과 우선주·워런트 기호는 뺀다", () => {
    const got = parseSymbols(file(["Y|A|Agilent|N| |N|100|N||A|A|N", "Y|BRK.B|Berkshire|N| |N|1|N||BRK.B|BRK.B|N", "Y|ABR$D|Arbor|N| |N|100|N||ABRpD|ABR-D|N", "Y|ZZZTX|Test|F| |N|40|Y||ZZZTX|ZZZTX|N"]), 1);
    expect([...got]).toEqual(["A", "BRK.B"]);
  });
  it("잘린 파일은 던진다 — 명단이 비면 전 종목이 0 으로 쌓인다", () => {
    expect(() => parseSymbols(file(["Y|A|Agilent|N| |N|100|N||A|A|N"]))).toThrow();
    expect(() => parseSymbols("<html>")).toThrow();
  });
});
