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
import { Textarea } from "@/packages/brand/react/inputs";
import styles from "./ceremony.module.css";
import {
  SubmitChordHint,
  SUBMIT_CHORD_ARIA,
  useChordSubmit,
} from "@/packages/brand/react/submit-chord";

/** One decline closes the document. */
export default function DeclineDialog({
  approver = false,
  onDecline,
  onClose,
}: {
  /** An approver declines to approve, not to sign, and the dialog says so. */
  approver?: boolean;
  onDecline(reason: string): Promise<void>;
  onClose(): void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  // The same condition as the button, so the Cmd/Ctrl+Enter chord cannot post an empty reason.
  const canDecline = !busy && reason.trim().length > 0;
  const onChordKeyDown = useChordSubmit(canDecline && (() => void decline()));

  async function decline() {
    setBusy(true);
    try {
      await onDecline(reason.trim());
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose}>
      <DialogContent onKeyDown={onChordKeyDown}>
        <DialogTitle>{approver ? "Decline to approve" : "Decline to sign"}</DialogTitle>
        <DialogDescription>
          Declining closes this document for everyone on it, and the sender is notified with your
          reason.
        </DialogDescription>
        <div className={styles.dialogFields}>
          <Field label="Reason" required>
            <Textarea
              size="touch"
              rows={4}
              placeholder="Why are you declining? (required)"
              value={reason}
              onValueChange={setReason}
            />
          </Field>
        </div>
        <DialogFooter>
          <Button size="touch" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            size="touch"
            loading={busy}
            disabled={!canDecline}
            onClick={decline}
            aria-keyshortcuts={SUBMIT_CHORD_ARIA}
          >
            Decline
            {!busy && <SubmitChordHint className="fx-kbd" />}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
