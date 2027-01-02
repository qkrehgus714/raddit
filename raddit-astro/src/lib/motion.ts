/**
 * 화면 움직임 (디자인 C "Clear Air", #211).
 *
 * - 숫자 굴림: 바뀐 숫자 자리만 위·아래로 굴린다(≤340ms). 나머지 글자는 그대로.
 * - FLIP: 표 순서가 바뀌면 행이 이전 자리에서 새 자리로 미끄러진다(380ms).
 * prefers-reduced-motion 이면 둘 다 즉시 바꾼다. 순수 계산(rollSegments·rollDir·flipDeltas)은 테스트한다.
 */

export interface RollSeg { ch: string; from?: string }

const isDigit = (c: string | undefined) => c != null && c >= "0" && c <= "9";

/** 오른쪽 끝을 맞춰 비교해, 숫자 자리에서 숫자로 바뀐 칸만 from 을 붙인다. */
export function rollSegments(old: string, next: string): RollSeg[] {
  const off = old.length - next.length;
  return [...next].map((ch, i) => {
    const o = old[i + off];
    return isDigit(ch) && isDigit(o) && o !== ch ? { ch, from: o } : { ch };
  });
}

/** 커지면 1(위로), 작아지면 -1. 숫자로 읽을 수 없으면 1. */
export function rollDir(old: string, next: string): 1 | -1 {
  const num = (s: string) => parseFloat(s.replace(/[^\d.\-]/g, ""));
  const a = num(old), b = num(next);
  return Number.isNaN(a) || Number.isNaN(b) || b >= a ? 1 : -1;
}

/** 이전 위치 − 새 위치. 양쪽에 있는 키만, 1px 이상만, 너무 먼 이동은 ±maxPx 로 자른다. */
export function flipDeltas(before: Map<string, number>, after: Map<string, number>, maxPx = 1200): Array<{ k: string; dy: number }> {
  const out: Array<{ k: string; dy: number }> = [];
  for (const [k, y1] of after) {
    const y0 = before.get(k);
    if (y0 == null) continue;
    const d = y0 - y1;
    if (Math.abs(d) < 1) continue;
    out.push({ k, dy: Math.max(-maxPx, Math.min(maxPx, d)) });
  }
  return out;
}

export const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const ROLL_MS = 340;
const EASE = "cubic-bezier(.2,.8,.2,1)";

/** el 의 글자를 text 로 바꾸며 바뀐 숫자 자리만 굴린다. 처음 값·움직임 줄이기면 바로 바꾼다. */
export function roll(el: HTMLElement, text: string) {
  const old = el.dataset.v;
  if (old === text) return;
  el.dataset.v = text;
  const t = el as HTMLElement & { _rt?: ReturnType<typeof setTimeout> };
  clearTimeout(t._rt);
  if (old == null || old === "" || reducedMotion() || !el.isConnected) { el.textContent = text; return; }
  const segs = rollSegments(old, text);
  if (!segs.some(s => s.from != null)) { el.textContent = text; return; }
  const dir = rollDir(old, text);
  el.textContent = "";
  for (const s of segs) {
    if (s.from == null) { el.append(document.createTextNode(s.ch)); continue; }
    const c = document.createElement("span"); c.className = "rc"; c.setAttribute("aria-hidden", "true");
    const st = document.createElement("span"); st.className = "rs";
    const A = document.createElement("span"), B = document.createElement("span");
    if (dir > 0) { A.textContent = s.from; B.textContent = s.ch; st.style.transform = "translateY(0)"; }
    else { A.textContent = s.ch; B.textContent = s.from; st.style.transform = "translateY(-50%)"; }
    st.append(A, B); c.append(st); el.append(c);
    requestAnimationFrame(() => requestAnimationFrame(() => { st.style.transform = dir > 0 ? "translateY(-50%)" : "translateY(0)"; }));
  }
  t._rt = setTimeout(() => { el.textContent = text; }, ROLL_MS + 40);
}

/** container 안 [data-k] 행의 현재 세로 위치 */
export function flipCapture(container: HTMLElement | undefined | null): Map<string, number> {
  const m = new Map<string, number>();
  if (!container) return m;
  container.querySelectorAll<HTMLElement>("[data-k]").forEach(el => m.set(el.dataset.k!, el.getBoundingClientRect().top));
  return m;
}

/** DOM 이 새 순서로 바뀐 뒤 부른다 — 이전 자리에서 새 자리로 미끄러진다. 위로 오른 행은 잠깐 강조. */
export function flipPlay(container: HTMLElement | undefined | null, before: Map<string, number>, maxRows = 80) {
  if (!container || !before.size || reducedMotion()) return;
  const els = new Map<string, HTMLElement>();
  container.querySelectorAll<HTMLElement>("[data-k]").forEach(el => els.set(el.dataset.k!, el));
  const after = new Map<string, number>();
  for (const [k, el] of els) after.set(k, el.getBoundingClientRect().top);
  const moves = flipDeltas(before, after).slice(0, maxRows);
  for (const { k, dy } of moves) {
    const el = els.get(k)!;
    el.style.transition = "none";
    el.style.transform = `translateY(${dy}px)`;
  }
  if (!moves.length) return;
  void container.offsetHeight;
  for (const { k, dy } of moves) {
    const el = els.get(k)!;
    el.style.transition = `transform 380ms ${EASE}`;
    el.style.transform = "";
    if (dy > 0) {
      el.classList.add("mv-up");
      setTimeout(() => el.classList.remove("mv-up"), 900);
    }
    setTimeout(() => { el.style.transition = ""; }, 420);
  }
}
