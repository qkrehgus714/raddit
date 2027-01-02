import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { closeDb, getDb } from "./db";
import { saveFeedback } from "./feedback";
import { hashPassword, parseHash, verifyPassword } from "./ownerPassword.mjs";
import { checkSession, createSession, OWNER_COOKIE, ownerHash, resetLoginLimit, SESSION_SEC, takeAttempt } from "./owner";
import { trackVisit } from "./visits";
import * as loginRoute from "../pages/api/owner/login";
import * as logoutRoute from "../pages/api/owner/logout";
import * as statsRoute from "../pages/api/owner/stats";
import OwnerPage from "../pages/owner.astro";

/** 오너 전용 통계 (#252) — 운영에는 앞단 인증이 없으므로 이 로그인만으로 막혀야 한다. */

const PW = "test-only-password-1234";
const HASH = await hashPassword(PW);
const ORIGIN = "https://raddit.example";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
const now = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  process.env.RADDIT_DB_PATH = ":memory:";
  process.env.OWNER_PASSWORD_HASH = HASH;
  closeDb();
  resetLoginLimit();
});
afterEach(() => {
  vi.useRealTimers();
  closeDb();
  delete process.env.RADDIT_DB_PATH;
  delete process.env.OWNER_PASSWORD_HASH;
});

function req(path: string, o: { method?: string; body?: unknown; cookie?: string; ip?: string; origin?: string | null } = {}): Request {
  const h = new Headers({ host: "raddit.example", "user-agent": CHROME, "x-forwarded-for": o.ip ?? "203.0.113.7" });
  if (o.origin !== null) h.set("origin", o.origin ?? ORIGIN);
  if (o.cookie) h.set("cookie", o.cookie);
  if (o.body !== undefined) h.set("content-type", "application/json");
  return new Request(`http://localhost${path}`, { method: o.method ?? "GET", headers: h, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
}
const call = (handler: unknown, request: Request) =>
  (handler as (c: unknown) => Promise<Response>)({ request, url: new URL(request.url), clientAddress: "127.0.0.1" });
const login = (password: unknown, o: Parameters<typeof req>[1] = {}) => call(loginRoute.POST, req("/api/owner/login", { method: "POST", body: { password }, ...o }));
const cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;
const stats = (cookie?: string, q = "") => call(statsRoute.GET, req(`/api/owner/stats${q}`, { cookie }));
async function page(cookie?: string, q = ""): Promise<{ res: Response; html: string }> {
  const c = await AstroContainer.create();
  const res = await c.renderToResponse(OwnerPage, { request: req(`/owner${q}`, { cookie }) });
  return { res, html: await res.text() };
}

describe("비밀번호 해시", () => {
  it("맞는 값만 통과하고 원문은 들어 있지 않다", async () => {
    expect(HASH).not.toContain(PW);
    expect(await verifyPassword(PW, parseHash(HASH)!)).toBe(true);
    expect(await verifyPassword(`${PW}x`, parseHash(HASH)!)).toBe(false);
    expect(await verifyPassword("", parseHash(HASH)!)).toBe(false);
  });
  it("같은 비밀번호도 소금이 달라 해시가 다르다", async () => { expect(await hashPassword(PW)).not.toBe(HASH); });
  it.each(["", "   ", "plain-password", "scrypt:1:1:1:a:b", "scrypt:32768:8:3::", `${HASH}:x`, HASH.replace("32768", "32769")])("깨진 해시 %j 는 설정 없음과 같다", (h) => {
    expect(parseHash(h)).toBeNull();
  });
  it("짧은 비밀번호로는 해시를 만들지 않는다", async () => { await expect(hashPassword("short")).rejects.toThrow(); });
});

describe("설정이 없으면 닫혀 있다", () => {
  it.each([undefined, "", "plain-password"])("OWNER_PASSWORD_HASH=%j → 페이지·API 모두 404", async (v) => {
    if (v === undefined) delete process.env.OWNER_PASSWORD_HASH; else process.env.OWNER_PASSWORD_HASH = v;
    expect(ownerHash()).toBeNull();
    const { res, html } = await page();
    expect(res.status).toBe(404);
    expect(html).not.toContain("password");
    expect((await stats()).status).toBe(404);
    expect((await login("")).status).toBe(404);
    expect((await login(v ?? "")).status).toBe(404);
    expect((await call(logoutRoute.POST, req("/api/owner/logout", { method: "POST", body: {} }))).status).toBe(404);
  });
});

describe("로그인 없이", () => {
  it("API 는 401 이고 데이터가 없다", async () => {
    const r = await stats();
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: "unauthorized" });
  });
  it("페이지는 401 과 로그인 폼만 — 의견·이메일이 새지 않는다", async () => {
    saveFeedback(getDb()!, { kind: "bug", message: "secret-message", email: "who@example.com" }, { headers: new Headers(), clientAddress: "" });
    const { res, html } = await page();
    expect(res.status).toBe(401);
    expect(html).toContain('type="password"');
    expect(html).not.toMatch(/secret-message|who@example\.com/);
  });
  it.each([undefined, "x"])("검색·캐시·틀 삽입을 막는 헤더 (쿠키 %j)", async (c) => {
    const { res, html } = await page(c && `${OWNER_COOKIE}=${c}`);
    for (const h of [res.headers, (await stats()).headers]) {
      expect(h.get("cache-control")).toContain("no-store");
      expect(h.get("x-robots-tag")).toContain("noindex");
    }
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(html).toMatch(/<meta name="robots" content="noindex, nofollow"/);
  });
});

describe("로그인", () => {
  it("맞으면 HttpOnly·Secure·SameSite 쿠키를 주고 페이지와 API 가 열린다", async () => {
    const r = await login(PW);
    expect(r.status).toBe(200);
    const sc = r.headers.get("set-cookie")!;
    expect(sc).toMatch(/^__Host-/);
    for (const a of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/", `Max-Age=${SESSION_SEC}`]) expect(sc).toContain(a);
    expect((await stats(cookieOf(r))).status).toBe(200);
    const { res, html } = await page(cookieOf(r));
    expect(res.status).toBe(200);
    expect(html).toContain("로그아웃");
    expect(html).not.toContain('type="password"');
  });
  it.each(["wrong-password", "", null, 1, { a: 1 }, ["x"], "x".repeat(2000)])("틀린 값 %j 은 쿠키 없이 거부", async (p) => {
    const r = await login(p);
    expect([400, 401]).toContain(r.status);
    expect(r.headers.get("set-cookie")).toBeNull();
  });
  it("다른 사이트에서 온 요청은 403", async () => {
    expect((await login(PW, { origin: "https://evil.example" })).status).toBe(403);
    expect((await login(PW, { origin: null })).status).toBe(403);
  });
  it("DB 에는 토큰 원문을 두지 않는다", async () => {
    const token = cookieOf(await login(PW)).split("=")[1]!;
    expect(JSON.stringify(getDb()!.prepare("SELECT * FROM owner_session").all())).not.toContain(token);
  });
});

describe("시도 제한", () => {
  it("한 주소에서 5번 틀리면 맞는 비밀번호도 429, 다른 주소는 된다", async () => {
    for (let i = 0; i < 5; i++) expect((await login("wrong-password")).status).toBe(401);
    const r = await login(PW);
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await login(PW, { ip: "198.51.100.9" })).status).toBe(200);
  });
  it("한꺼번에 보내도 5번까지만 확인한다", async () => {
    const rs = await Promise.all(Array.from({ length: 12 }, () => login("wrong-password")));
    expect(rs.filter(r => r.status === 401)).toHaveLength(5);
    expect(rs.filter(r => r.status === 429)).toHaveLength(7);
  });
  it("같은 IPv6 /64 안에서 주소를 바꿔도 묶인다", async () => {
    for (let i = 1; i <= 5; i++) await login("wrong-password", { ip: `2001:db8:1:2::${i}` });
    expect((await login("wrong-password", { ip: "2001:db8:1:2::99" })).status).toBe(429);
  });
  it("15분이 지나면 풀리고, 성공하면 그 주소의 횟수를 지운다", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 0; i < 5; i++) await login("wrong-password");
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1000);
    expect((await login(PW)).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await login("wrong-password")).status).toBe(401);
    expect((await login(PW)).status).toBe(200);
  });
  it("주소를 바꿔 가며 시도해도 전체 60번에서 멈춘다", () => {
    const at = (i: number, t = 1_000_000) => "retryAfter" in takeAttempt(`198.51.100.${i}`, t);
    expect(Array.from({ length: 62 }, (_, i) => at(i)).filter(Boolean)).toHaveLength(2);
    expect(at(200, 1_000_000 + 899)).toBe(true);
    expect(at(200, 1_000_000 + 900)).toBe(false);
  });
});

describe("세션 쿠키", () => {
  it.each(["", "x", "a".repeat(43), "%E0%A4%A", "' OR 1=1 --", "__proto__"])("위조 값 %j 은 401", async (v) => {
    await login(PW);
    expect((await stats(`${OWNER_COOKIE}=${v}`)).status).toBe(401);
    expect((await page(`${OWNER_COOKIE}=${v}`)).res.status).toBe(401);
  });
  it("한 글자만 바꿔도 거부한다", async () => {
    const c = cookieOf(await login(PW));
    const bad = c.slice(0, -2) + (c.at(-2) === "A" ? "B" : "A") + c.at(-1);
    expect((await stats(bad)).status).toBe(401);
  });
  it("기간이 지나면 서버에서 거부한다 — 브라우저가 쿠키를 계속 보내도", async () => {
    const t = createSession(getDb()!, HASH, now());
    const h = new Headers({ cookie: `${OWNER_COOKIE}=${t}` });
    expect(checkSession(getDb()!, HASH, h, now() + SESSION_SEC - 5)).toBe(true);
    expect(checkSession(getDb()!, HASH, h, now() + SESSION_SEC + 1)).toBe(false);
  });
  it("비밀번호를 바꾸면 전에 연 세션은 끊긴다", async () => {
    const c = cookieOf(await login(PW));
    process.env.OWNER_PASSWORD_HASH = await hashPassword("another-password-5678");
    expect((await stats(c)).status).toBe(401);
  });
  it("로그아웃하면 복사해 둔 쿠키도 못 쓴다", async () => {
    const c = cookieOf(await login(PW));
    const out = (o = {}) => call(logoutRoute.POST, req("/api/owner/logout", { method: "POST", body: {}, cookie: c, ...o }));
    expect((await out({ origin: "https://evil.example" })).status).toBe(403);
    expect((await stats(c)).status).toBe(200);
    const r = await out();
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await stats(c)).status).toBe(401);
  });
});

describe("화면", () => {
  const seed = (message: string, o: Record<string, unknown> = {}) =>
    saveFeedback(getDb()!, { kind: "bug", message, screen: "detail:NVDA", ...o }, { headers: new Headers({ "x-forwarded-for": String(o.ip ?? "1.1.1.1") }), clientAddress: "" });
  const session = () => `${OWNER_COOKIE}=${createSession(getDb()!, HASH, now())}`;

  it("의견은 글자로만 나온다 (XSS)", async () => {
    const evil = `<script>alert(1)</script><img src=x onerror=alert(2)>"'><svg/onload=alert(3)>`;
    seed(evil);
    getDb()!.prepare("INSERT INTO feedback (ts, day, kind, message, email, screen) VALUES (?, '2026-01-01', 'bug', 'm', '<b>x</b>@e.co', 'detail:<i>')").run(now());
    getDb()!.prepare("INSERT INTO page_view (ts, day, path, ref_host, utm_source, visitor) VALUES (?, ?, '/', '<u>h</u>', '<u>s</u>', 'v')").run(now(), new Date().toISOString().slice(0, 10));
    const { res, html } = await page(session());
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toMatch(/<script>alert|<img src=x|<svg\/onload|<b>x<|<i>|<u>/);
    // 뚫려도 실행되지 않게 스크립트는 nonce 로만 허용한다
    const nonce = /script-src 'nonce-([^']+)'/.exec(res.headers.get("content-security-policy")!)![1];
    const tags = html.match(/<script[^>]*>/g)!;
    expect(tags.length).toBeGreaterThan(0);
    for (const t of tags) expect(t).toContain(`nonce="${nonce}"`);
  });
  it("주소의 값은 화면에 그대로 싣지 않는다", async () => {
    const { html } = await page(session(), "?kind=%3Cscript%3Ealert(9)&days=%3Cb%3E");
    expect(html).not.toContain("alert(9)");
  });
  it("시험 의견은 기본으로 숨기고 시험 칸에서만 보인다", async () => {
    seed("[test #240] check");
    seed("real one", { kind: "useful" });
    const c = session();
    expect((await page(c)).html).toContain("real one");
    expect((await page(c)).html).not.toContain("[test #240]");
    expect((await page(c, "?kind=test")).html).toContain("[test #240]");
    expect((await page(c, "?kind=bug")).html).not.toMatch(/real one|\[test #240\]/);
  });
  it("수집 지연을 화면 맨 위와 API 에 알린다", async () => {
    const c = session();
    const { html } = await page(c);
    expect(html.indexOf("수집 상태")).toBeGreaterThan(0);
    expect(html.indexOf("수집 상태")).toBeLessThan(html.indexOf("own-tiles"));
    expect(html).toContain("지연");
    expect((await (await stats(c)).json()).collection).toMatchObject({ stale: true });
    getDb()!.prepare("INSERT INTO mention_snap (ts, ticker, rank, mentions) VALUES (?, 'A', 1, 1)").run(now() - 60);
    expect((await (await stats(c)).json()).collection.items[0]).toMatchObject({ key: "history", stale: false });
  });
  it("데이터가 없으면 안내한다", async () => {
    const { html } = await page(session());
    expect(html).toContain("아직 방문 기록이 없습니다");
    expect(html).toContain("아직 의견이 없습니다");
  });
  it("스크립트와 같은 숫자 — API 의 기간 합계", async () => {
    const h = (ip: string) => ({ method: "GET", url: new URL("http://localhost/"), headers: new Headers({ "user-agent": CHROME, "x-forwarded-for": ip }), status: 200, contentType: "text/html", clientAddress: "" });
    const db = getDb()!;
    trackVisit(db, h("1.1.1.1"), now()); trackVisit(db, h("1.1.1.1"), now()); trackVisit(db, h("2.2.2.2"), now());
    trackVisit(db, h("1.1.1.1"), now() - 6 * 86400); trackVisit(db, h("1.1.1.1"), now() - 7 * 86400); trackVisit(db, h("1.1.1.1"), now() - 30 * 86400);
    const r = await (await stats(session())).json();
    expect(r.totals).toEqual([
      { days: 1, views: 3, visitors: 2 }, { days: 7, views: 4, visitors: 3 }, { days: 30, views: 5, visitors: 4 },
    ]);
    expect(r.daily).toHaveLength(30);
  });
  it("DB 를 열 수 없으면 503", async () => {
    closeDb();
    getDb(() => null);
    expect((await login(PW)).status).toBe(503);
    expect((await stats(`${OWNER_COOKIE}=x`)).status).toBe(503);
    expect((await page()).res.status).toBe(503);
  });
});

describe("공개 화면과 분리", () => {
  it("오너 페이지는 방문으로 세지 않는다", () => {
    for (const p of ["/owner", "/owner/"]) {
      expect(trackVisit(getDb()!, { method: "GET", url: new URL(`http://localhost${p}`), headers: new Headers({ "user-agent": CHROME }), status: 200, contentType: "text/html", clientAddress: "" })).toBe(false);
    }
  });
  it("공개 화면 코드에 오너 페이지 주소가 없다", async () => {
    const files = import.meta.glob(["../components/*.tsx", "../layouts/*.astro", "../pages/index.astro", "./i18n.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(files).length).toBeGreaterThan(5);
    for (const [f, src] of Object.entries(files)) expect(src, f).not.toMatch(/["'`/]owner\b/);
  });
});
