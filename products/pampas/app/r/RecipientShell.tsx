"use client";
import { useEffect, useState } from "react";
import { Form } from "@codefoxai/pampas-react";

const SESSION_KEY = "pampas:rt";
const RESERVED = new Set(["preview", "embed", "pw"]);

type ShellState =
  | { token: string; hidden: Record<string, string>; utm: Record<string, string>; prefill: Record<string, string> }
  | "missing"
  | null;

// Client shell for /r/{token} (§6's hosted-page rule): the token never renders server-side —
// it's read from location.pathname, stripped from the URL immediately, and parked in
// sessionStorage so a reload (landing on the tokenless /r) survives. URL params are read
// the way the gated HostedForm reads them: caller-derived passthrough only — no definition
// exists client-side yet, so nothing definition-derived may filter them (the renderer
// filters prefill by `prefillable` itself, and createRecipientDraft re-filters hidden
// server-side).
export function RecipientShell() {
  const [state, setState] = useState<ShellState>(null);

  useEffect(() => {
    // Params are captured BEFORE the replaceState strips them from the URL.
    const flat: Record<string, string> = {};
    new URLSearchParams(location.search).forEach((v, k) => { if (!(k in flat)) flat[k] = v; });
    const m = location.pathname.match(/^\/r\/(.+)$/);
    let tok: string | null;
    if (m) {
      try {
        tok = decodeURIComponent(m[1]);
      } catch {
        tok = null; // malformed %-encoding — same invalid-link state as no token
      }
      if (tok !== null) {
        history.replaceState(null, "", "/r"); // tokenless URL immediately
        sessionStorage.setItem(SESSION_KEY, tok);
      }
    } else {
      tok = sessionStorage.getItem(SESSION_KEY); // reload within the session
    }
    if (!tok) {
      setState("missing");
      return;
    }
    const utm = Object.fromEntries(Object.entries(flat).filter(([k]) => k.startsWith("utm_")));
    const passthrough = Object.fromEntries(Object.entries(flat).filter(([k]) => !RESERVED.has(k) && !k.startsWith("utm_")));
    const prefill = Object.fromEntries(Object.entries(passthrough).filter(([, v]) => v.length <= 500));
    setState({ token: tok, hidden: passthrough, utm, prefill });
  }, []);

  if (state === "missing") {
    return (
      <div className="pf-form pf-form--error">
        <p>This link isn&apos;t valid. Open the link from your email again.</p>
      </div>
    );
  }
  if (!state) return <div className="pf-form pf-form--loading" />; // SSR + pre-token paint: nothing leaks
  return <Form recipientToken={state.token} baseUrl="" hidden={state.hidden} utm={state.utm} prefill={state.prefill} />;
}
