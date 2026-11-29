"use client";

import { useState } from "react";
import type { SavedMarks } from "@/lib/ceremony/signature-identity";
import { CONSENT_TEXTS } from "@/lib/legal";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { signApi } from "./api";
import styles from "./ceremony.module.css";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

/**
 * Bottom dock shown until consent is accepted. When the ceremony requires
 * an emailed code, the OTP card gates the Continue button (the server
 * enforces the same order — consent POSTs 403 until the code verifies).
 */
interface Props {
  token: string;
  /** Which CONSENT_TEXTS entry this document was sent under. */
  consentTextVersion: number;
  otpRequired: boolean;
  otpVerified: boolean;
  /** Running inside a host app's iframe: the OTP cookie must work third-party. */
  embedded?: boolean;
  /** `saved`: the marks the mailbox, now proved, has saved to offer. */
  onOtpVerified(saved: SavedMarks): void;
  onConsented(): void;
  onError(message: string): void;
}

export default function ConsentBanner({
  token,
  consentTextVersion,
  otpRequired,
  otpVerified,
  embedded,
  onOtpVerified,
  onConsented,
  onError,
}: Props) {
  const [busy, setBusy] = useState(false);
  const gated = otpRequired && !otpVerified;

  async function accept() {
    setBusy(true);
    try {
      await signApi<{ ok: true }>(token, "/consent");
      onConsented();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.bottomDock}>
      {gated && <OtpCard token={token} embedded={embedded} onVerified={onOtpVerified} onError={onError} />}
      <div className={styles.dockInner}>
        <p className={styles.consentText}>
          {CONSENT_TEXTS[consentTextVersion]}{" "}
          {/* Its own tab: leaving the ceremony mid-consent would lose the signer's place. */}
          <a href={withBasePath("/trust")} target="_blank" rel="noopener noreferrer" className={styles.inlineLink}>
            How your data is handled
          </a>
        </p>
        <Button variant="primary" size="touch" loading={busy} disabled={gated} onClick={accept}>
          Continue
        </Button>
      </div>
    </div>
  );
}

function OtpCard({
  token,
  embedded,
  onVerified,
  onError,
}: {
  token: string;
  embedded?: boolean;
  onVerified(saved: SavedMarks): void;
  onError(message: string): void;
}) {
  const [requested, setRequested] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function request() {
    setBusy(true);
    try {
      await signApi<{ ok: true }>(token, "/otp/request");
      setRequested(true);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    try {
      const { verified, saved } = await signApi<{ verified: boolean; saved: SavedMarks }>(token, "/otp/verify", {
        body: { code: code.trim(), ...(embedded ? { embedded: true } : {}) },
      });
      if (verified) onVerified(saved);
      else onError("That code isn’t right. Check the email and try again.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Alert
      tone="info"
      size="sm"
      live="off"
      role="note"
      className={styles.otpCard}
      title="This document requires a verification code sent to your email."
    >
      {!requested ? (
        <Button variant="primary" size="touch" loading={busy} onClick={request}>
          Email me a code
        </Button>
      ) : (
        <div className={styles.otpRow}>
          <Field label="Verification code" className={styles.otpField}>
            <Input
              size="touch"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              inputClassName={styles.otpInput}
              value={code}
              onValueChange={(v) => setCode(v.replace(/\D/g, ""))}
            />
          </Field>
          <Button variant="primary" size="touch" loading={busy} disabled={code.length !== 6} onClick={verify}>
            Verify
          </Button>
          <Button variant="ghost" size="touch" disabled={busy} onClick={request}>
            Resend
          </Button>
        </div>
      )}
    </Alert>
  );
}
