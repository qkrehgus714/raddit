import test from "node:test";
import assert from "node:assert/strict";
import { pickItems, prepareSeries, coverage, segments, buildText, textLength, buildHtml } from "./card.mjs";

const item = (ticker, o = {}) => ({
  ticker, name: `${ticker} Inc.`, level: "surge", mentions: 50, baseline: 10, baseline_src: "7d",
  ratio: 5, price: 20, flags: [], ...o,
});
const H = 3600;

test("선별: 적은 언급·저가·ETF·단어형·watch 를 빼고 배수 순", () => {
  const got = pickItems([
    item("AAA", { ratio: 4 }), item("BBB", { ratio: 9 }), item("FEW", { mentions: 12 }),
    item("PNY", { price: 2.5 }), item("NOP", { price: null }), item("ETF", { flags: ["etf"] }),
    item("WRD", { flags: ["word_ticker"] }), item("WCH", { level: "watch" }),
  ]);
  assert.deepEqual(got.map(i => i.ticker), ["BBB", "AAA"]);
});

test("선별: 같은 회사 티커는 배수가 큰 하나만", () => {
  const got = pickItems([item("GOOG", { name: "Alphabet Inc.", ratio: 4 }), item("GOOGL", { name: "Alphabet Inc.", ratio: 5 })]);
  assert.deepEqual(got.map(i => i.ticker), ["GOOGL"]);
});

test("시계열: 창 밖을 자르고, 목록 밖 시각은 0 이 아니라 null", () => {
  const now = 1000 * H;
  const s = { t: [now - 200 * H, now - 2 * H, now - H], m: [9, null, 7], b: [1, null, 2] };
  assert.deepEqual(prepareSeries(s, now, 7).map(p => p.m), [null, 7]);
});

test("공백: 2시간 넘게 비면 선을 끊는다", () => {
  const pts = [0, 1, 2, 30, 31].map(h => ({ t: h * H, m: 5, b: 1 }));
  assert.deepEqual(segments(pts, "m").map(s => s.length), [3, 2]);
  const withNull = [{ t: 0, m: 5 }, { t: H, m: null }, { t: 2 * H, m: 6 }];
  assert.deepEqual(segments(withNull, "m").map(s => s.length), [1, 1]);
});

test("채움 비율: 이력이 있는 시간 / 창 전체 시간", () => {
  const now = 168 * H;
  const pts = Array.from({ length: 84 }, (_, i) => ({ t: (i + 84) * H, m: 1, b: 1 }));
  assert.equal(coverage(pts, 7), 0.5);
  assert.equal(coverage([], 7), 0);
  assert.ok(now);
});

test("문구: 280자 이내, 링크는 23자로 센다", () => {
  const long = Array.from({ length: 5 }, (_, i) => item(`TICK${i}`, { mentions: 12345, baseline: 1234 }));
  const text = buildText(long, { at: Date.UTC(2026, 11, 30, 15), url: `https://example.com/${"a".repeat(300)}` });
  assert.ok(textLength(text) <= 280, String(textLength(text)));
  assert.match(text, /Not financial advice/);
  assert.equal(textLength(`a https://example.com/${"b".repeat(90)}`), 25);
});

test("문구: 날짜는 미국 동부, 평소 값의 출처를 구분하고 가격은 없다", () => {
  const at = Date.UTC(2026, 11, 30, 2);
  const a = buildText([item("AAA", { baseline: 6.41 })], { at, url: "https://x.y" });
  assert.match(a, /Dec 29/);
  assert.match(a, /AAA: 50 mentions \(usual 6\.4\)/);
  assert.doesNotMatch(a, /\$|%/);
  const b = buildText([item("AAA", { baseline_src: "24h" })], { at, url: "https://x.y" });
  assert.match(b, /day before 10/);
});

test("HTML: 외부에서 온 이름을 이스케이프한다", () => {
  const now = 1000 * H;
  const html = buildHtml([item("AAA", { name: "<script>x</script>" })], [{ t: now - H, m: 5, b: 1 }, { t: now, m: 6, b: 1 }], { at: now * 1000, days: 7, host: "x.y" });
  assert.doesNotMatch(html, /<script>/);
});

test("차트 라벨: 언급이 평소보다 낮으면 평소 라벨은 언급 숫자 위에 온다", () => {
  const now = 1000 * H;
  const html = buildHtml([item("AAA", { mentions: 8, baseline: 31 })],
    [{ t: now - H, m: 140, b: 30 }, { t: now, m: 8, b: 31 }], { at: now * 1000, days: 7, host: "x.y" });
  const m = Number(html.match(/class="end"[^>]* y="([\d.]+)"/)[1]);
  const b = Number(html.match(/y="([\d.]+)">usual<\/text>/)[1]);
  assert.ok(b < m, `usual ${b}, mentions ${m}`);
});

test("경계: 점이 없거나 하나뿐이거나 모두 0 이어도 NaN 이 없다", () => {
  const now = 1000 * H;
  for (const pts of [[], [{ t: now, m: 0, b: 0 }], [{ t: now, m: null, b: null }]]) {
    const html = buildHtml([item("AAA")], pts, { at: now * 1000, days: 7, host: "x.y" });
    assert.doesNotMatch(html, /NaN|undefined|Infinity/);
  }
});

test("경계: 언급 20건·$5 는 포함, 바로 아래는 제외", () => {
  const got = pickItems([item("IN", { mentions: 20, price: 5 }), item("LOW", { mentions: 19 }), item("CHP", { price: 4.99 })]);
  assert.deepEqual(got.map(i => i.ticker), ["IN"]);
});
