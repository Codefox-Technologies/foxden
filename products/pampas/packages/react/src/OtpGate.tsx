"use client";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, formatString, type PampasClient, type Strings } from "@codefoxai/pampas-core";

// The §9 gesture rule lives here: requestOtp fires ONLY on an explicit click — never on
// mount, never on render. On verify success the session goes to the client (the bearer
// rides every later call) and to the Form via onVerified; the Form owns persistence
// (sessionStorage, in an effect) and the onSessionChange callback.
export interface OtpGateProps {
  client: PampasClient;
  recipientToken: string;
  maskedEmail: string;
  strings: Strings;
  modal?: boolean;
  onVerified(session: string): void;
}

// otp_locked / otp_limit end this gate's usefulness for now — disable everything and
// leave the mapped string standing (§9: lockout blocks issuing AND verifying).
const LOCK_CODES = new Set(["otp_locked", "otp_limit"]);
// Refusals about the code that was typed: they sit under the code field, the rest under the form.
const CODE_FIELD_CODES = new Set(["otp_incorrect", "otp_expired"]);
// The server's reissue cooldown (lib/recipients/otp.ts OTP_REISSUE_COOLDOWN_MS): inside it a resend
// sends nothing, so the button says how long until one would.
const OTP_RESEND_COOLDOWN_S = 60;

/** The gate's emblem: a lock on the password gate, an envelope on the emailed-code gate. Decorative. */
export function GateMark({ kind }: { kind: "lock" | "mail" }) {
  return (
    <span className="pf-gate-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {kind === "lock"
          ? <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>
          : <><rect x="3.5" y="5.5" width="17" height="13" rx="2" /><path d="m4 7 8 6 8-6" /></>}
      </svg>
    </span>
  );
}

export function OtpGate({ client, recipientToken, maskedEmail, strings, modal = false, onVerified }: OtpGateProps) {
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const gateRef = useRef<HTMLFormElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!modal) return;
    const gate = gateRef.current;
    if (!gate) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = () => Array.from(gate.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    ));
    (focusable()[0] ?? gate).focus();

    const trapFocus = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key !== "Tab") return;
      const targets = focusable();
      if (targets.length === 0) { event.preventDefault(); return; }
      const first = targets[0];
      const last = targets[targets.length - 1];
      if (event.shiftKey && (document.activeElement === first || !gate.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !gate.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", trapFocus);
    return () => {
      document.removeEventListener("keydown", trapFocus);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [modal]);

  useEffect(() => {
    if (sent) gateRef.current?.querySelector<HTMLInputElement>("#pf-otp-code")?.focus();
  }, [sent]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  // A refusal about the code keeps what was typed and selects it, so the next attempt is just typing.
  // After the render that re-enables the field: it is disabled while the call is out.
  const refocus = useRef(false);
  const flagCode = (message: string) => { setCodeError(message); refocus.current = true; };
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    const el = gateRef.current?.querySelector<HTMLInputElement>("#pf-otp-code");
    el?.focus(); el?.select();
  }, [busy, codeError]);

  const fail = (e: unknown) => {
    const codeStr = e instanceof ApiError ? e.code : null;
    if (codeStr && LOCK_CODES.has(codeStr)) setLocked(true);
    const attempts = e instanceof ApiError && e.body && typeof e.body === "object"
      ? (e.body as Record<string, unknown>).attemptsRemaining
      : undefined;
    const message = codeStr === "otp_incorrect" && typeof attempts === "number" && Number.isFinite(attempts)
      ? formatString(strings.otpIncorrectAttempts, { attempts })
      : codeStr ? strings.errors[codeStr] ?? strings.unavailable : strings.unavailable;
    if (codeStr && CODE_FIELD_CODES.has(codeStr)) flagCode(message);
    else setError(message);
  };

  const request = async () => {
    if (busy || locked || cooldown > 0) return;
    setBusy(true); setError(null); setCodeError(null);
    try {
      const r = await client.requestOtp({ recipientToken });
      setNotice(!sent ? strings.otpSent : r.reissued ? strings.otpResent : strings.otpNotResent);
      setSent(true);
      setCooldown(OTP_RESEND_COOLDOWN_S);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const verify = async () => {
    if (busy || locked) return;
    if (code.length !== 6) { flagCode(strings.otpCodeShort); return; }
    setBusy(true); setError(null); setCodeError(null);
    try {
      const r = await client.verifyOtp({ recipientToken, code });
      client.setRespondentSession(r.session);
      onVerified(r.session);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <form
      ref={gateRef}
      className="pf-otp"
      role={modal ? "dialog" : undefined}
      aria-modal={modal ? true : undefined}
      aria-labelledby={modal ? titleId : undefined}
      tabIndex={modal ? -1 : undefined}
      noValidate
      onSubmit={(e) => { e.preventDefault(); void verify(); }}
    >
      <GateMark kind="mail" />
      <h1 id={titleId}>{strings.otpTitle}</h1>
      <p className="pf-otp-hint">{strings.otpHint.replace("{email}", maskedEmail)}</p>
      {!sent ? (
        <button type="button" className="pf-button" disabled={busy || locked} onClick={() => void request()}>{strings.otpRequest}</button>
      ) : (
        <>
          <p className="pf-otp-sent" role="status">{notice}</p>
          <div className={`pf-field${codeError ? " pf-field--error" : ""}`}>
            <label className="pf-label" htmlFor="pf-otp-code">{strings.otpCodeLabel}</label>
            <input
              id="pf-otp-code" className="pf-input pf-otp-code" type="text" inputMode="numeric"
              autoComplete="one-time-code" maxLength={6} value={code} disabled={locked || busy}
              aria-invalid={codeError ? true : undefined} aria-describedby={codeError ? "pf-otp-code-error" : undefined}
              onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); if (codeError) setCodeError(null); if (error) setError(null); }}
            />
            {codeError && <p id="pf-otp-code-error" className="pf-error" role="alert">{codeError}</p>}
          </div>
          <button type="submit" className="pf-button" disabled={busy || locked}>{strings.otpVerify}</button>
          <button type="button" className="pf-button pf-button--secondary" disabled={busy || locked || cooldown > 0} onClick={() => void request()}>
            {cooldown > 0 ? formatString(strings.otpResendIn, { seconds: cooldown }) : strings.otpResend}
          </button>
        </>
      )}
      {error && <p className="pf-error" role="alert">{error}</p>}
    </form>
  );
}
