"use client";

import { useState } from "react";
import { BrandScreen } from "@/components/brand/BrandScreen";
import styles from "@/components/ceremony/ceremony.module.css";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";

/**
 * The §8 two-step entry form. Step 1 captures name + email and requests a
 * 6-digit code; step 2 verifies it. A wrong code shows an inline error and
 * stays on the code step; success navigates to the freshly created
 * ceremony's signingUrl. API problem responses render inline as-is.
 */
export default function DirectLinkForm({ slug, title, mailOff }: { slug: string; title: string; mailOff: boolean }) {
  const [step, setStep] = useState<"identity" | "code">("identity");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function post(path: string, body: Record<string, string>): Promise<Response> {
    return fetch(`/api/s/${encodeURIComponent(slug)}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /** RFC 9457 problem body → the most specific message it carries. */
  async function problemMessage(res: Response): Promise<string> {
    try {
      const p = (await res.json()) as { title?: string; detail?: string };
      return p.detail ?? p.title ?? "Something went wrong";
    } catch {
      return "Something went wrong";
    }
  }

  async function requestCode(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await post("request-code", { name: name.trim(), email: email.trim() });
      if (!res.ok) {
        setError(await problemMessage(res));
        return;
      }
      setCode("");
      setStep("code");
    } catch {
      setError("Something went wrong. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function verify(): Promise<void> {
    setBusy(true);
    setError(null);
    let navigating = false;
    try {
      const res = await post("verify", { name: name.trim(), email: email.trim(), code });
      if (!res.ok) {
        setError(await problemMessage(res));
        return;
      }
      const body = (await res.json()) as { verified: false } | { signingUrl: string };
      if ("signingUrl" in body) {
        // Stay busy — the browser is navigating away.
        navigating = true;
        window.location.assign(body.signingUrl);
        return;
      }
      setError("That code isn’t right. Check the email and try again.");
    } catch {
      setError("Something went wrong. Check your connection and try again.");
    } finally {
      if (!navigating) setBusy(false);
    }
  }

  const refusal = error && (
    <Alert tone="danger" size="sm" live="assertive">
      {error}
    </Alert>
  );

  // The code that proves the visitor's address goes by email. With mail off it
  // can never arrive, so the form would leave them waiting for nothing ():
  // say so, and where to turn instead.
  if (mailOff)
    return (
      <BrandScreen>
        <h1 className="fx-screen-title">{title}</h1>
        <Alert data-testid="direct-link-mail-off" tone="warning" live="off" title="This link cannot be used yet">
          Signing from this link starts with a code sent to your email, and this server does not send email yet. Ask
          the person who shared the link to send you the document to sign instead.
        </Alert>
      </BrandScreen>
    );

  return (
    <BrandScreen>
      <h1 className="fx-screen-title">{title}</h1>
      {step === "identity" ? (
        <>
          <p className="fx-screen-body">
            You’ve been invited to sign this document. Enter your details and we’ll email you
            a 6-digit code to continue.
          </p>
          <form
            className={styles.screenForm}
            onSubmit={(e) => {
              e.preventDefault();
              void requestCode();
            }}
          >
            <Field label="Name">
              <Input size="touch" type="text" autoComplete="name" required value={name} onValueChange={setName} />
            </Field>
            <Field label="Email">
              <Input size="touch" type="email" autoComplete="email" required value={email} onValueChange={setEmail} />
            </Field>
            {refusal}
            <Button
              type="submit"
              variant="primary"
              size="touch"
              block
              loading={busy}
              disabled={!name.trim() || !email.trim()}
            >
              Email me a code
            </Button>
          </form>
        </>
      ) : (
        <>
          <p className="fx-screen-body">
            We sent a 6-digit code to <strong>{email.trim()}</strong>. Enter it below to open
            your document.
          </p>
          <form
            className={styles.screenForm}
            onSubmit={(e) => {
              e.preventDefault();
              void verify();
            }}
          >
            <Field label="Verification code">
              <Input
                size="touch"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                placeholder="000000"
                inputClassName={styles.otpInput}
                value={code}
                onValueChange={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))}
              />
            </Field>
            {refusal}
            <Button type="submit" variant="primary" size="touch" block loading={busy} disabled={code.length !== 6}>
              Verify
            </Button>
            <div className={styles.screenActions}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  // Wrong email at step 1? Back to identity — reloading is
                  // the only way out today, and it costs the name too.
                  setStep("identity");
                  setError(null);
                  setCode("");
                }}
              >
                Use a different email
              </Button>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void requestCode()}>
                Resend code
              </Button>
            </div>
          </form>
        </>
      )}
    </BrandScreen>
  );
}
