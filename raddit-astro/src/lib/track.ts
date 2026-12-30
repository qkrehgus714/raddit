/** 브라우저에서 주요 동작을 자체 서버에 알린다 (#240). 쿠키·식별자를 보내지 않고, 실패해도 화면에 영향이 없다. */
export function track(name: "ticker_open" | "tab" | "range" | "share", value: string): void {
  try {
    void fetch("/api/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, value }),
      credentials: "same-origin", // dev 서버의 basic_auth 를 통과하려면 필요하다
      keepalive: true,            // 누르자마자 페이지를 떠나도 전송된다
    }).catch(() => {});
  } catch { /* 집계는 부가 기능 */ }
}
