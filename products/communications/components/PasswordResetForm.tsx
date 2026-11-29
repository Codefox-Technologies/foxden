"use client";
import { useState, type FormEvent } from "react";
import { errorMessage, write } from "@/lib/client/api";

/**
 * The two halves of "Forgot your password?" (`lib/auth/reset.ts`): `ask` mails a link to an address, `choose` sets
 * the new password with the link's token. Each says what happened in a sentence; nothing here says whether an
 * address has an account.
 */
export function PasswordResetForm({ step, token }: { step: "ask" | "choose"; token?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      if (step === "ask") await write("/auth/password-reset", { email: data.get("email") });
      else await write("/auth/password-reset/confirm", { token, password: data.get("password") });
      setDone(true);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  if (done) {
    return (
      <>
        <p role="status" className="fx-screen-body">
          {step === "ask"
            ? "If that address has a password here, a link to choose a new one is on its way. It works once, for the next hour."
            : "Your password is changed, and you are signed out everywhere else."}
        </p>
        <a className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" href="/login?local=1">
          Back to sign in
        </a>
      </>
    );
  }
  return (
    <form onSubmit={submit}>
      {step === "ask" ? (
        <label className="fx-label fx-screen-field">
          Email
          <input className="fx-input fx-input-touch" name="email" type="email" autoComplete="username" autoFocus required />
        </label>
      ) : (
        <label className="fx-label fx-screen-field">
          New password, at least 12 characters
          <input className="fx-input fx-input-touch" name="password" type="password" autoComplete="new-password" minLength={12} autoFocus required />
        </label>
      )}
      {error && (
        <p role="alert" className="fx-screen-alert">
          {error}
        </p>
      )}
      <button className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" disabled={busy}>
        {busy ? "Sending…" : step === "ask" ? "Email me a link" : "Save the new password"}
      </button>
      <a className="fx-btn fx-btn-ghost fx-btn-sm login-password-link" href="/login?local=1">
        Back to sign in
      </a>
    </form>
  );
}
