"use client";

import { useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import styles from "./ceremony.module.css";
import {
  SubmitChordHint,
  SUBMIT_CHORD_ARIA,
  useChordSubmit,
} from "@/packages/brand/react/submit-chord";

/**
 * "Ask someone else to sign": who should sign instead, and why. The sender
 * allowed it and the signer has not started; the server re-checks both.
 */
export default function DelegateDialog({
  onDelegate,
  onClose,
  mailOff = false,
}: {
  onDelegate(to: { name: string; email: string; reason: string }): Promise<void>;
  onClose(): void;
  /** Mail is off: the sender, not an email, brings the delegate their link. */
  mailOff?: boolean;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const canSend = !busy && name.trim() !== "" && email.trim() !== "" && reason.trim() !== "";
  const onChordKeyDown = useChordSubmit(canSend && (() => void send()));

  async function send() {
    setBusy(true);
    try {
      await onDelegate({ name: name.trim(), email: email.trim(), reason: reason.trim() });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose}>
      <DialogContent onKeyDown={onChordKeyDown}>
        <DialogTitle>Ask someone else to sign</DialogTitle>
        <DialogDescription>
          {mailOff
            ? "The sender passes them a new link and this one stops working. Your reason is kept with the signing record."
            : "They get a new link by email and this one stops working. The sender is told, and your reason is kept with the signing record."}
        </DialogDescription>
        <div className={styles.dialogFields}>
          <Field label="Their name" required>
            <Input size="touch" type="text" autoComplete="off" value={name} onValueChange={setName} />
          </Field>
          <Field label="Their email" required>
            <Input size="touch" type="email" autoComplete="off" value={email} onValueChange={setEmail} />
          </Field>
          <Field label="Why should they sign instead?" required>
            <Textarea size="touch" rows={3} value={reason} onValueChange={setReason} />
          </Field>
        </div>
        <DialogFooter>
          <Button size="touch" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="touch"
            loading={busy}
            disabled={!canSend}
            onClick={send}
            aria-keyshortcuts={SUBMIT_CHORD_ARIA}
          >
            Send to them
            {!busy && <SubmitChordHint className="fx-kbd" />}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
