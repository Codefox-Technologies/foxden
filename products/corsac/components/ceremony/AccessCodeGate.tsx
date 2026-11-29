"use client";

import { useRef, useState } from "react";
import { BrandScreen } from "@/components/brand/BrandScreen";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { PasswordInput } from "@/packages/brand/react/inputs";
import { ApiError } from "@codefox/shared/http/client";
import { signApi } from "./api";
import styles from "./ceremony.module.css";
import TestModeBanner from "./TestModeBanner";

/**
 * Stands in front of the document when the sender gave this signer an access
 * code (0029). Nothing of the document is drawn, and the server serves none of
 * it, until the code is accepted; the verified state binds to this browser's
 * ceremony cookie, so a reload brings the document in.
 */
export default function AccessCodeGate({
  token,
  docTitle,
  testMode,
}: {
  token: string;
  docTitle: string;
  testMode: boolean;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const { verified } = await signApi<{ verified: boolean }>(token, "/access-code", {
        body: { code: code.trim() },
      });
      if (verified) {
        window.location.reload();
        return;
      }
      setMessage("That access code isn’t right. Check it with the sender and try again.");
    } catch (err) {
      // 429 carries the lockout; every other refusal speaks for itself.
      setMessage(
        err instanceof ApiError && err.status === 429
          ? "Too many attempts. Try again in 15 minutes, or ask the sender to reset your code."
          : err instanceof Error
            ? err.message
            : "Something went wrong",
      );
    } finally {
      setBusy(false);
      // The button went busy under the signer's focus: hand it back to the code, selected to retype,
      // so the refusal (the field's description) is read and nobody has to find the field again.
      requestAnimationFrame(() => input.current?.select());
    }
  }

  return (
    <BrandScreen brand={null}>
      {testMode && (
        <div className={styles.screenNotice}>
          <TestModeBanner />
        </div>
      )}
      <h1 className="fx-screen-title">Enter your access code</h1>
      <p className="fx-screen-body">
        The sender of &ldquo;{docTitle}&rdquo; gave you an access code, by phone or chat rather than by
        email. Enter it to open the document.
      </p>
      <form className={styles.screenForm} onSubmit={submit}>
        <Field label="Access code" error={message}>
          <PasswordInput
            ref={input}
            size="touch"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={256}
            value={code}
            onValueChange={setCode}
          />
        </Field>
        <Button type="submit" variant="primary" size="touch" block loading={busy} disabled={code.trim() === ""}>
          Open document
        </Button>
      </form>
    </BrandScreen>
  );
}
