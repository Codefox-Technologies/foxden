"use client";
import { useEffect, useState } from "react";
import { Checkbox } from "@brand/react/Choice";
import { Button } from "@brand/react/controls";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@brand/react/Dialog";

export interface AllReview {
  action: "accept" | "dismiss";
  suggestions: { id: string; term: string; kind: "new" | "variants"; soundsLike: string[] }[];
}

/**
 * The step before every suggestion is decided at once. The misheard forms are off until asked for: a term's spelling
 * only guides the notes, but a form is replaced in every transcript, and the AI proposes everyday words among them.
 */
export function GlossaryAllDialog({ review, busy, onClose, onConfirm }: {
  review: AllReview | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (forms: boolean) => void;
}) {
  const [forms, setForms] = useState(false);
  useEffect(() => setForms(false), [review]);
  const list = review?.suggestions ?? [];
  const terms = list.filter((s) => s.kind === "new").length;
  const count = forms ? list.length : terms;
  const example = list.find((s) => s.soundsLike.length);

  if (review?.action === "dismiss") {
    return (
      <ConfirmDialog
        open
        title={`Dismiss ${list.length} suggestions?`}
        message="They are not suggested again. You can still add any of them yourself."
        confirmLabel="Dismiss"
        busy={busy}
        onConfirm={() => onConfirm(false)}
        onCancel={onClose}
      />
    );
  }
  return (
    <Dialog open={!!review} onClose={onClose}>
      <DialogContent size="sm" dismissible={!busy}>
        <DialogTitle>{`Accept ${list.length} suggestions?`}</DialogTitle>
        <DialogDescription>Notes will spell these names and terms the way they are written here.</DialogDescription>
        {example && (
          <Checkbox
            className="mt-3"
            checked={forms}
            onChange={(e) => setForms(e.target.checked)}
            label="Also correct what they were heard as"
            description={`Every transcript then shows “${example.term}” wherever it says “${example.soundsLike[0]}”. Leave this off if everyday words are among them.${terms < list.length ? " Suggestions of more forms stay in the list while it is off." : ""}`}
          />
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" onClick={() => onConfirm(forms)} disabled={!count} loading={busy}>{`Accept ${count}`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
