"use client";
import { useEffect, useState, type ReactNode } from "react";
import { Form } from "@codefoxai/pampas-react";
import { TestModeNotice } from "@/app/f/[key]/HostedForm";

const SESSION_KEY = "pampas:rt-resume";

type ShellState = { token: string; recipientToken?: string } | "missing" | null;

// A sent response's resume link: say what is still possible, not only that it is over.
const STRINGS = {
  resumeAlready: "This response was already sent. If you need to change your answers, use the link in your confirmation email if you got one, or contact whoever sent you the form.",
};

function ErrorCard({ title, children }: { title: string; children: ReactNode }) {
  return <>
    <h1 style={{ margin: "0 0 8px", fontSize: "1.25em" }}>{title}</h1>
    {children}
  </>;
}

// Client shell for /e/{token} — the emailed resume link (§13). Same token discipline as
// /r: read from location.pathname, replaceState to the tokenless /e, park in
// sessionStorage for reloads. No param reading beyond the token: the draft already holds
// hidden/utm/answers, so the Form resumes it as-is.
export function ResumeShell() {
  const [state, setState] = useState<ShellState>(null);
  const [testMode, setTestMode] = useState(false);

  useEffect(() => {
    const m = location.pathname.match(/^\/e\/(.+)$/);
    let tok: string | null;
    if (m) {
      try {
        tok = decodeURIComponent(m[1]);
      } catch {
        tok = null; // malformed %-encoding — same invalid-link state as no token
      }
      if (tok !== null) {
        history.replaceState(null, "", "/e"); // tokenless URL immediately
        sessionStorage.setItem(SESSION_KEY, tok);
      }
    } else {
      tok = sessionStorage.getItem(SESSION_KEY); // reload within the session
    }
    if (!tok) {
      setState("missing");
      return;
    }
    // An OTP recipient re-entering by emailed resume link re-gates: the draft read's 401
    // carries no recipient token, so pass the one this browser session already holds
    // (from an earlier /r visit) alongside — it powers the gate's request/verify. Plain
    // /e drafts (anonymous or link-recipient) never gate, so its absence is fine.
    setState({ token: tok, recipientToken: sessionStorage.getItem("pampas:rt") ?? undefined });
  }, []);

  // The Form reads the draft itself but does not hand back its test-mode flag, so the shell asks the
  // same route once for it. An OTP draft answers 401 here until the gate is passed: no notice then.
  const token = state && state !== "missing" ? state.token : null;
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetch(`/api/public/drafts/${encodeURIComponent(token)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { testMode?: unknown } | null) => { if (!cancelled && body?.testMode === true) setTestMode(true); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [token]);

  if (state === "missing") {
    return (
      <div className="pf-form pf-form--error">
        <ErrorCard title="This link isn't valid">
          <p>Open the link from your email again.</p>
        </ErrorCard>
      </div>
    );
  }
  if (!state) return <div className="pf-form pf-form--loading" />; // SSR + pre-token paint: nothing leaks
  return <>
    {testMode ? <TestModeNotice /> : null}
    <Form strings={STRINGS} resumeToken={state.token} recipientToken={state.recipientToken} baseUrl="" renderError={(code) => code === "draft_not_found"
    // A dead link names no form (the draft that knew it is gone), so the way back is the form's own link.
    ? <ErrorCard title="This link no longer works">
        <p>It has expired or was already used. Saved answers are kept for a limited time after the last change, and the link stops working once the response is sent. To start again, open the form from the link or page where you first found it.</p>
      </ErrorCard>
    : undefined} />
  </>;
}
