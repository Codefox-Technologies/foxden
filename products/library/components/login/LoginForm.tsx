"use client";

import { useEffect, useRef } from "react";
import { PasswordInput } from "@/packages/brand/react/inputs";

/**
 * Beyond the shared form, it keeps the address a refusal came back with, and gives the refusal the focus,
 * so a screen reader hears it.
 */
export function LoginForm({ action, next, email, refused }: { action: string; next?: string; email?: string; refused: boolean }) {
  useEffect(() => {
    if (!refused) return;
    forgetRefusal();
    const alert = document.querySelector<HTMLElement>(".fx-screen-card [role='alert']");
    if (!alert) return;
    alert.tabIndex = -1;
    alert.focus();
  }, [refused]);
  return (
    <form method="post" action={action}>
      {next && <input type="hidden" name="next" value={next} />}
      <label className="fx-label fx-screen-field">
        Email
        <input className="fx-input fx-input-touch" name="email" type="email" autoComplete="email" defaultValue={email} required autoFocus={!refused} />
      </label>
      <label className="fx-label fx-screen-field">
        Password
        <input className="fx-input fx-input-touch" name="password" type="password" autoComplete="current-password" required />
      </label>
      <button type="submit" className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit">
        Sign in
      </button>
    </form>
  );
}

/**
 * The refusal is in the address (`?error=`) because the form is a plain post. It leaves once drawn, so a
 * reload does not show it again.
 */
function forgetRefusal(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("error")) return;
  url.searchParams.delete("error");
  window.history.replaceState(window.history.state, "", url);
}

/** The two must match before the form posts; the server checks the same. */
export function SetPasswordForm({ token, refused }: { token: string; refused: boolean }) {
  const confirm = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!refused) return;
    forgetRefusal();
    document.querySelector<HTMLElement>(".fx-screen-card [role='alert']")?.focus();
  }, [refused]);
  const check = () => confirm.current?.setCustomValidity(confirm.current.value && confirm.current.value !== password.current?.value ? "The two passwords are not the same." : "");
  return (
    <form method="post" action="/api/auth/password">
      <input type="hidden" name="token" value={token} />
      <label className="fx-label fx-screen-field">
        New password
        <PasswordInput ref={password} size="touch" name="password" autoComplete="new-password" minLength={12} required autoFocus={!refused} onInput={check} />
      </label>
      <label className="fx-label fx-screen-field">
        Type it again
        <PasswordInput ref={confirm} size="touch" name="confirm" autoComplete="new-password" minLength={12} required onInput={check} />
      </label>
      <button type="submit" className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit">Set password and sign in</button>
    </form>
  );
}
