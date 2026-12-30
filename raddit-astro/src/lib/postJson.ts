/** 자기 화면에서 온 작은 JSON POST 만 받는다 (의견·동작 집계 공용). */

/**
 * 다른 사이트가 방문자 브라우저를 시켜 보내는 것을 막는다. 브라우저는 POST 에 항상 Origin 을 붙인다.
 * url 은 프록시 뒤에서 localhost 라 Host 헤더와 비교한다.
 */
export function sameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin"), host = headers.get("host");
  if (!origin || !host) return false;
  try { return new URL(origin).host === host.toLowerCase(); } catch { return false; }
}

/** 본문을 max 바이트까지만 읽어 객체로. 크거나 깨졌거나 객체가 아니면 null. */
export async function readJson(request: Request, max: number): Promise<Record<string, unknown> | null> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json") || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
