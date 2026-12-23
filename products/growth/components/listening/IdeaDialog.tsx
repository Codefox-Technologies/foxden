"use client";

import { useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";
import { IDEA_COPY, IDEA_NOTE_MAX } from "@/lib/listening/idea-words";
import "./ideas.css";

/** `onSave` answers its refusal, if any, which stays in the dialog. */
export function IdeaDialog({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (note: string) => Promise<string | null> }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setNote("");
    setError(null);
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{IDEA_COPY.dialogTitle}</DialogTitle>
        <DialogDescription className="growth-dialog-desc">{IDEA_COPY.dialogLine}</DialogDescription>
        <form
          className="growth-idea-form"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            try {
              const refused = await onSave(note.trim());
              if (refused) return setError(refused);
              setNote("");
              setError(null);
              onClose();
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label={IDEA_COPY.noteLabel} hint={IDEA_COPY.noteHint} optional error={error ?? undefined}>
            <Input name="note" value={note} onChange={(event) => setNote(event.currentTarget.value)} maxLength={IDEA_NOTE_MAX} placeholder={IDEA_COPY.notePlaceholder} autoFocus />
          </Field>
          <FormActions>
            <Button type="button" variant="secondary" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {IDEA_COPY.save}
            </Button>
          </FormActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
