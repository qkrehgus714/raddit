/** 화면 구석 의견 버튼 (#240). 누르면 그 자리에 작은 양식이 열린다 — 화면을 가로막지 않는다. */
import { createSignal, For, Show } from "solid-js";
import { makeT, type Lang } from "../lib/i18n";
import { FEEDBACK_KINDS, FEEDBACK_MAX, FEEDBACK_MIN, isEmail, type FeedbackKind } from "../lib/feedbackRules";

export default function Feedback(props: { lang: Lang; screen: () => string }) {
  const t = makeT(props.lang);
  const [open, setOpen] = createSignal(false);
  const [kind, setKind] = createSignal<FeedbackKind | null>(null) /* 미리 고르지 않는다 — 분류가 기본값으로 쏠린다 */;
  const [message, setMessage] = createSignal("");
  const [email, setEmail] = createSignal("");
  const [err, setErr] = createSignal("");
  const [state, setState] = createSignal<"edit" | "sending" | "done">("edit");
  let btn: HTMLButtonElement | undefined, hp: HTMLInputElement | undefined;

  const show = () => { setErr(""); if (state() === "done") setState("edit"); setOpen(true); };
  const hide = () => { setOpen(false); queueMicrotask(() => btn?.focus()); };

  async function send(e: Event) {
    e.preventDefault();
    if (state() === "sending") return;
    const text = message().trim(), mail = email().trim();
    if (!kind()) return setErr(t("fb.errKind"));
    if (text.length < FEEDBACK_MIN) return setErr(t("fb.errMessage"));
    if (mail && !isEmail(mail)) return setErr(t("fb.errEmail"));
    setErr("");
    setState("sending");
    try {
      const r = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: kind(), message: text, email: mail, screen: props.screen(), lang: props.lang, website: hp?.value ?? "" }),
      });
      if (!r.ok) { setState("edit"); setErr(t(r.status === 429 ? "fb.errMany" : "fb.errSend")); return; }
      setKind(null); setMessage(""); setEmail("");
      setState("done");
    } catch {
      setState("edit");
      setErr(t("fb.errSend"));
    }
  }

  return (
    <Show when={open()} fallback={<button ref={btn} type="button" class="btn fb-btn" aria-haspopup="dialog" onClick={show}>{t("fb.open")}</button>}>
      {/* on: 은 위임 없이 이 요소에 바로 붙는다 — Esc 가 문서까지 올라가 상세 탭을 닫지 않게 */}
      <section class="fb-panel" role="dialog" aria-labelledby="fb-title"
        on:keydown={(e: KeyboardEvent) => { if (e.key === "Escape" && !e.isComposing) { e.stopPropagation(); hide(); } }}>
        <div class="fb-hd">
          <h2 id="fb-title">{t("fb.title")}</h2>
          <button type="button" class="cl-close" aria-label={t("common.close")} onClick={hide}>&times;</button>
        </div>
        <Show when={state() !== "done"} fallback={<p role="status" tabindex="-1" ref={(el) => queueMicrotask(() => el.focus())}>{t("fb.thanks")}</p>}>
          <form style={{ display: "contents" }} onSubmit={send} noValidate>
            <fieldset class="fb-kinds" aria-label={t("fb.kind")}>
              <For each={FEEDBACK_KINDS}>{(k) => (
                <button type="button" aria-pressed={kind() === k} onClick={() => setKind(k)}>{t(`fb.kind.${k}`)}</button>
              )}</For>
            </fieldset>
            <label>{t("fb.message")}
              <textarea maxLength={FEEDBACK_MAX} placeholder={t("fb.placeholder")} value={message()}
                ref={(el) => queueMicrotask(() => el.focus())} onInput={(e) => setMessage(e.currentTarget.value)} />
            </label>
            <label>{t("fb.email")}
              <input type="email" autocomplete="email" maxLength={254} value={email()} onInput={(e) => setEmail(e.currentTarget.value)} />
            </label>
            <div class="fb-hp" aria-hidden="true"><input type="text" name="website" tabindex="-1" autocomplete="off" ref={hp} /></div>
            <p class="fb-note">{t("fb.emailNote")}</p>
            <Show when={err()}><p class="fb-err" role="alert">{err()}</p></Show>
            <div class="fb-ft">
              <span class="cnt">{message().length}/{FEEDBACK_MAX}</span>
              <button type="submit" class="btn" disabled={state() === "sending"}>{t(state() === "sending" ? "fb.sending" : "fb.send")}</button>
            </div>
          </form>
        </Show>
      </section>
    </Show>
  );
}
