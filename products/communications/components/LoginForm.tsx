"use client";
import { useState, type FormEvent } from "react";
import { errorMessage, write } from "@/lib/client/api";
import type { PasswordDoor } from "@/lib/auth/codefox";
// `codefoxHref` is drawn only when the page's sign-in doors include Codefox; `password` is `passwordDoor`'s answer: the
// form, the form behind a quiet link (the break-glass door beside Admin), or none.
export function LoginForm({ next, codefoxHref, codefoxLabel, initialError, password = "form", forgot = false }: { next?: string; codefoxHref?: string; codefoxLabel?: string; initialError?: string; password?: PasswordDoor; /** This server can email a reset link. */ forgot?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ?? "");
  const [showPassword, setShowPassword] = useState(password === "form");
  const destination = next ?? "/inbox";
  // Someone already signed in never reaches this form: the page sends them on from the server.
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await write("/auth/login", {
        email: data.get("email"),
        password: data.get("password"),
      });
      location.assign(destination);
    } catch (error) {
      setError(errorMessage(error));
      setBusy(false);
    }
  }
  return (
    <>
      {codefoxHref && (
        <>
          <a href={codefoxHref} className="fx-btn fx-btn-touch fx-screen-cta">
            {codefoxLabel}
          </a>
          {showPassword && (
            <div className="fx-screen-or" aria-hidden>
              or
            </div>
          )}
        </>
      )}
      {!showPassword && error && (
        <p role="alert" className="fx-screen-alert">
          {error}
        </p>
      )}
      {!showPassword && password === "link" && (
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm login-password-link" onClick={() => setShowPassword(true)}>
          Sign in with a password
        </button>
      )}
      {showPassword && (
        <form onSubmit={submit}>
          <label className="fx-label fx-screen-field">
            Email
            <input
              className="fx-input fx-input-touch"
              name="email"
              type="email"
              autoComplete="username"
              autoFocus={password === "link"}
              required
            />
          </label>
          <label className="fx-label fx-screen-field">
            Password
            <input
              className="fx-input fx-input-touch"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </label>
          {error && (
            <p role="alert" className="fx-screen-alert">
              {error}
            </p>
          )}
          <button className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          {forgot && (
            <a className="fx-btn fx-btn-ghost fx-btn-sm login-password-link" href="/forgot-password">
              Forgot your password?
            </a>
          )}
        </form>
      )}
    </>
  );
}
