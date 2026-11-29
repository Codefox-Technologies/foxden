"use client";

import { useEffect, useRef } from "react";
import { PasswordInput } from "@/packages/brand/react/inputs";

/**
 * Library's password form inside the shared SignInScreen (its `children`, the built-in form's markup). It does two
 * things the shared form cannot yet: it keeps the address a refusal came back with, and it gives the refusal the
 * screen drew the focus, so a screen reader hears it and Tab goes on from there (den-library G7).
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
        {/* The first thing a person does here is type their address: the field has the focus, unless a refusal does. */}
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
 * A refusal rides in the address (`?error=`) because the form is a plain post. Once it is drawn it leaves the address,
 * so a reload is a fresh page rather than the same refusal again.
 */
function forgetRefusal(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("error")) return;
  url.searchParams.delete("error");
  window.history.replaceState(window.history.state, "", url);
}

/**
 * The set-your-password form (/password/[token]): the new password twice, each with the library's show-and-hide, so a
 * typo is caught here instead of costing a new link. The second must match before the form posts; the server checks
 * the same. A refusal it came back with takes the focus and leaves the address.
 */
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
