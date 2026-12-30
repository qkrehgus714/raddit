/**
 * 기동 직후 자기 자신에게 요청을 한 번 보낸다 (#246).
 *
 * 이력 수집·급증 신호는 미들웨어에서, 즉 첫 요청에서 켜진다. 자동 보안 업데이트가 서비스를
 * 재시작했는데 아무도 접속하지 않아 언급 이력이 5일(124칸) 비었다. 빌드 때 이 파일이
 * dist/server 로 복사되어 entry.mjs 끝에서 실행된다 (wakeOnBoot.mjs).
 */

/** @param {Record<string, string | undefined>} env */
export function wakeUrl(env) {
  const host = env.HOST || "localhost";
  const any = host === "0.0.0.0" || host === "::";
  return `http://${any ? "127.0.0.1" : host}:${env.PORT || 4321}/api/version`;
}

export async function wake(url, {
  get = (u) => fetch(u, { signal: AbortSignal.timeout(10_000) }),
  tries = 30,
  sleep = () => new Promise((r) => setTimeout(r, 2_000)),
  warn = console.warn,
} = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    if (i) await sleep();
    try {
      const res = await get(url);
      if (res.ok) return true;
      last = `HTTP ${res.status}`;
    } catch (e) {
      last = e instanceof Error ? e.message : e;
    }
  }
  warn(`[wake] 자기 요청 실패 — 첫 방문 전까지 이력 수집이 켜지지 않습니다 (${url}):`, last);
  return false;
}
