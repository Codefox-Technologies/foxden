"use client";
import { useState, type FormEvent } from "react";
import { errorMessage, write } from "@/lib/client/api";

/** The first manager's account, from the setup link (`app/api/auth/setup`). Signed in at once, to the inbox. */
export function FirstManagerForm({ token }: { token?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await write("/auth/setup", { token, name: data.get("name"), email: data.get("email"), password: data.get("password") });
      location.assign("/inbox");
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <label className="fx-label fx-screen-field">
        Your name
        <input className="fx-input fx-input-touch" name="name" autoComplete="name" autoFocus required />
      </label>
      <label className="fx-label fx-screen-field">
        Email
        <input className="fx-input fx-input-touch" name="email" type="email" autoComplete="username" required />
      </label>
      <label className="fx-label fx-screen-field">
        Password, at least 12 characters
        <input className="fx-input fx-input-touch" name="password" type="password" autoComplete="new-password" minLength={12} required />
      </label>
      {error && (
        <p role="alert" className="fx-screen-alert">
          {error}
        </p>
      )}
      <button className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" disabled={busy}>
        {busy ? "Creating…" : "Create my account"}
      </button>
    </form>
  );
}
