"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setAccessCodeAction } from "@/app/(dashboard)/documents/actions";
import styles from "@/components/dashboard/dashboard.module.css";
import { attempt } from "@/lib/attempt";
import { ACCESS_CODE_MAX_LENGTH, ACCESS_CODE_MIN_LENGTH } from "@/lib/access-code-rule";
import { Button } from "@/packages/brand/react/controls";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";

/**
 * A pending signer's access code (0029): the secret the sender shares out of
 * band so the inbox alone does not open the document. The code is never shown
 * back, so the only things to do are set one or reset it, and a reset takes
 * effect at once (the old code and any lockout are gone).
 */
export default function AccessCodeControl({
  docId,
  recipientId,
  name,
  hasCode,
}: {
  docId: string;
  recipientId: string;
  name: string;
  hasCode: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      // A refused code is the field's to say; a failed request is toasted as well.
      const result = await attempt(
        `Could not save the access code for ${name}`,
        () => setAccessCodeAction(docId, recipientId, code),
        { inline: true },
      );
      if (result.error) {
        setError(result.error);
        return;
      }
      setCode("");
      setOpen(false);
      setDone(true);
      router.refresh();
    });
  }

  return (
    <div className={styles.inlineControl}>
      <p className={styles.inlineNote}>
        {hasCode ? "An access code is needed to open the document." : "No access code."}
        {!open && (
          <Button
            size="sm"
            onClick={() => {
              setOpen(true);
              setDone(false);
            }}
          >
            {hasCode ? "Reset access code" : "Add access code"}
            <span className="fx-sr-only"> for {name}</span>
          </Button>
        )}
        {done && <span role="status">Access code saved. Share it with {name} yourself.</span>}
      </p>
      {open && (
        <form onSubmit={submit} className={styles.inlineForm}>
          <Field
            label={`New access code for ${name}`}
            hint={`${ACCESS_CODE_MIN_LENGTH} to ${ACCESS_CODE_MAX_LENGTH} characters. Tell them by phone or chat, not by email. The old code stops working now.`}
            error={error}
          >
            <Input
              type="text"
              autoComplete="off"
              minLength={ACCESS_CODE_MIN_LENGTH}
              maxLength={ACCESS_CODE_MAX_LENGTH}
              value={code}
              disabled={pending}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <FormActions>
            <Button size="sm" disabled={pending} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" loading={pending} disabled={code.trim().length < ACCESS_CODE_MIN_LENGTH}>
              Save access code
            </Button>
          </FormActions>
        </form>
      )}
    </div>
  );
}
