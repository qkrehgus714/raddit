/**
 * 물음표 도움말 — 휴대폰에서도 눌러서 열린다(title 툴팁은 터치에서 안 보인다).
 * 브라우저 기본 popover 라 가로 스크롤·overflow 에 잘리지 않고, 바깥을 누르거나 Esc 로 닫힌다.
 */
import { createUniqueId, For } from "solid-js";

export default function Help(props: { label: string; title: string; lines: string[] }) {
  const id = `help-${createUniqueId()}`;
  let btn!: HTMLButtonElement, pop!: HTMLDivElement;
  /** 단추 아래(자리가 없으면 위)에, 화면 안으로 */
  const place = (e: ToggleEvent) => {
    if (e.newState !== "open") return;
    const b = btn.getBoundingClientRect(), M = 12;
    const left = Math.max(M, Math.min(b.left - 16, innerWidth - pop.offsetWidth - M));
    const below = b.bottom + 8, fits = below + pop.offsetHeight + M <= innerHeight;
    pop.style.left = `${left}px`;
    pop.style.top = `${fits ? below : Math.max(M, b.top - 8 - pop.offsetHeight)}px`;
  };
  return (
    <>
      <button type="button" class="help" ref={btn} popovertarget={id} aria-label={props.label}>?</button>
      <div class="help-pop" id={id} ref={pop} popover="auto" role="note" on:toggle={place}>
        <b>{props.title}</b>
        <For each={props.lines}>{(l) => <p>{l}</p>}</For>
      </div>
    </>
  );
}
