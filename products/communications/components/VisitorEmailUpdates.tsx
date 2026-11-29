"use client";
import { useState, type FormEvent } from "react";
import { Mail, X } from "lucide-react";
import type { EmbedAppearance, VisitorConversation } from "@/lib/client/types";
import { errorMessage, write } from "@/lib/client/api";
import { safeSession } from "@/packages/brand/react/storage";

// The line above the composer that turns a chat into something the visitor can walk away from: once there is a
// conversation, ask for an address (or show the one replies will go to). Drawn only when the instance can send email
// and the inbox has not hidden the email field.
export function VisitorEmailUpdates({
  email,
  slug,
  headers,
  appearance,
  hasMessages,
  onSaved,
}: {
  email: VisitorConversation["email"];
  slug: string;
  headers: Record<string, string>;
  appearance: EmbedAppearance;
  hasMessages: boolean;
  onSaved: () => void;
}) {
  const copy = appearance.copy;
  const dismissKey = `communications:email-prompt-dismissed:${slug}`;
  const [editing, setEditing] = useState(false);
  const [dismissed, setDismissed] = useState(() => typeof window !== "undefined" && safeSession.get(dismissKey) === "1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [value, setValue] = useState(email.address ?? "");
  if (!email.available || appearance.emailField === "hidden" || !hasMessages) return null;
  const on = !!email.address && email.updates;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await write(`/visitor/email?inbox=${encodeURIComponent(slug)}`, { email: value.trim() }, "PUT", headers);
      setEditing(false);
      onSaved();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  if (on && !editing) {
    const [before, after = ""] = copy.emailOnLine.split("{email}");
    return (
      <div className="visitor-email visitor-email-on" role="status">
        <Mail size={14} aria-hidden="true" />
        <span>
          {before}
          {copy.emailOnLine.includes("{email}") && <strong>{email.address}</strong>}
          {after}
        </span>
        <button type="button" className="visitor-email-link" onClick={() => { setValue(email.address ?? ""); setEditing(true); }}>
          {copy.emailChangeLabel}
        </button>
      </div>
    );
  }
  if (dismissed && !editing) return null;
  return (
    <form className="visitor-email visitor-email-ask" onSubmit={save}>
      <div className="visitor-email-copy">
        <Mail size={15} aria-hidden="true" />
        <span id="visitor-email-prompt">{copy.emailPromptLine}</span>
        {!editing && (
          <button
            type="button"
            className="visitor-email-dismiss"
            aria-label={copy.emailDismissLabel}
            title={copy.emailDismissLabel}
            onClick={() => { safeSession.set(dismissKey, "1"); setDismissed(true); }}
          >
            <X size={14} />
          </button>
        )}
      </div>
      <div className="visitor-email-row">
        <input
          className="fx-input"
          type="email"
          name="email"
          autoComplete="email"
          required
          maxLength={320}
          placeholder={copy.emailPlaceholder}
          aria-labelledby="visitor-email-prompt"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button className="fx-btn fx-btn-primary" disabled={busy}>
          {busy ? copy.emailSavingLabel : copy.emailSaveLabel}
        </button>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
    </form>
  );
}
