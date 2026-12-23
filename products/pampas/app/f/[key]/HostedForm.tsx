"use client";
import { useEffect, useState } from "react";
import { Form, setDraftMemoryOnly } from "@codefoxai/pampas-react";
import type { Disclosure, FormDefinition, Strings } from "@codefoxai/pampas-core";
import { CaptchaWidget } from "./CaptchaWidget";
import { useFrameMessages } from "./FrameMessages";

function appendDeferredHeadHtml(carrier: HTMLScriptElement): void {
  let html: unknown;
  try {
    html = JSON.parse(carrier.textContent ?? "");
  } catch {
    return;
  }
  if (typeof html !== "string") return;

  const template = document.createElement("template");
  template.innerHTML = html;
  for (const source of template.content.querySelectorAll("script")) {
    const script = document.createElement("script");
    for (const attribute of source.attributes) {
      script.setAttribute(attribute.name, attribute.value);
    }
    script.textContent = source.textContent;
    source.replaceWith(script);
  }
  document.head.append(...Array.from(template.content.childNodes));
  carrier.dataset.applied = "true";
}

/** The test-mode notice every respondent page shows (/f and the /e resume page): in the page's flow, not over it. */
export function TestModeNotice() {
  return (
    <div role="status" className="mx-auto mb-4 w-full max-w-[720px] rounded-md bg-accent-fill px-3 py-1.5 text-center text-sm text-accent-fg">
      Test mode: answers here are not counted and are deleted every night.
    </div>
  );
}

// The form's title sits on the form's own column: classic and focus each keep their width and inset.
const TITLE_COLUMN = {
  classic: { maxWidth: 720, paddingInline: "clamp(20px,4vw,48px)" },
  focus: { maxWidth: 880, paddingInline: "clamp(20px,3vw,32px)" },
} as const;
// The pair (title, form) is centred together: the title takes the auto top margin the form would.
const TITLE_CSS = ".pf-hosted-title+.pf-form{margin-top:0}";

export function HostedForm(p: { formKey: string; definition?: FormDefinition; disclosure?: Disclosure; baseUrl: string; hidden: Record<string, string>; utm: Record<string, string>; prefill?: Record<string, string>; embed: boolean; preview?: string; strings?: Strings; testMode?: boolean; title?: string; mode?: "preview"; keepDraft?: boolean }) {
  // `?embed=1&keep=0` (a form framed on another site): the draft stays in this page's memory, never in the browser's storage.
  // Set before the form mounts, so its first read of a saved draft already reads memory.
  if (p.embed && p.keepDraft === false) setDraftMemoryOnly(true);
  // Known on the server, so the banner is there from the first paint and after a reload; a draft's
  // own answer (a ?preview link forces test mode) still turns it on later.
  const [testMode, setTestMode] = useState(p.testMode ?? false);
  const showTitle = Boolean(p.title && p.definition && !p.embed);
  useEffect(() => { if (p.embed) document.body.style.background = "transparent"; }, [p.embed]);
  const tellFrameSubmitted = useFrameMessages(p.embed && p.mode !== "preview", p.formKey);
  // A redirect after a submit must leave the frame, not open inside it: the whole window is sent to it, and where the
  // framing page does not allow that the person is given the link, which a click can always follow.
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  useEffect(() => {
    const carrier = document.getElementById("pf-head-island");
    if (!(carrier instanceof HTMLScriptElement)) return;
    let applied = false;
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (applied || !(target instanceof Element) || !target.closest(".pf-welcome .pf-button")) return;
      applied = true;
      appendDeferredHeadHtml(carrier);
      document.removeEventListener("click", onClick);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
  return <>
    {testMode ? <TestModeNotice /> : null}
    {showTitle && p.definition ? <>
      <h1
        className="pf-hosted-title"
        style={{ ...TITLE_COLUMN[p.definition.layout === "focus" ? "focus" : "classic"], boxSizing: "border-box", width: "100%", margin: "auto auto 0", fontFamily: p.definition.theme?.fontFamily, fontSize: "clamp(1.5rem,4vw,2rem)", lineHeight: 1.2, textWrap: "balance" }}
      >
        {p.title}
      </h1>
      <style>{TITLE_CSS}</style>
    </> : null}
    {/* No inline definition (password-gated) -> live mode: the renderer fetches it, gate and all. */}
    <Form formKey={p.formKey} definition={p.definition} disclosure={p.disclosure} mode={p.mode ?? (p.definition ? "offline-first" : "live")} baseUrl={p.baseUrl} hidden={p.hidden} utm={p.utm} prefill={p.prefill} preview={p.preview} strings={p.strings}
      onTestModeChange={setTestMode}
      renderCaptcha={(ctx) => <CaptchaWidget {...ctx} />}
      onSubmitted={(r) => {
        tellFrameSubmitted();
        const to = r.thankYou.redirectUrl;
        if (!to) return;
        if (!p.embed) { window.location.assign(to); return; }
        setLeaveTo(to);
        try { window.top!.location.href = to; } catch { /* blocked by the framing page's sandbox: the link below still works */ }
      }} />
    {leaveTo ? <p className="pf-embed-continue"><a className="pf-button" href={leaveTo} target="_top" rel="noopener">{p.strings?.continue ?? "Continue"}</a></p> : null}
  </>;
}
