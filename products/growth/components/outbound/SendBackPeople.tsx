"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

/** Answers with a toast, since the section it lives in goes when nobody waits any more. */
export function SendBackPeople({ sequenceId, people, run }: { sequenceId: string; people: Array<{ id: string; name: string }>; run: (prev: ActionState, form: FormData) => Promise<ActionState> }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const close = () => {
    if (busy) return;
    setError(null);
    setOpen(false);
  };
  const who = people.length === 1 ? people[0]!.name : `these ${people.length} people`;
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {people.length === 1 ? `Send ${people[0]!.name} back` : "Send them all back"}
      </Button>
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogContent size="sm" closeLabel="Close">
          <DialogTitle>{`Send ${who} back?`}</DialogTitle>
          <DialogDescription>Nothing is sent to them. Whoever asked gets them back, with your note.</DialogDescription>
          <form
            className="growth-stack"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              try {
                const form = new FormData();
                form.set("sequence_id", sequenceId);
                for (const p of people) form.append("enrolment_id", p.id);
                if (note.trim()) form.set("note", note.trim());
                const done = await answerOf(run({}, form));
                if (done.error) return setError(refused(done));
                setOpen(false);
                setNote("");
                toast(done.notice ?? "Sent back.", { tone: "success" });
                router.refresh();
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label="A note for whoever asked" optional error={error ?? undefined}>
              <Textarea name="note" rows={3} maxLength={500} value={note} onChange={(event) => setNote(event.currentTarget.value)} autoFocus />
            </Field>
            <FormActions>
              <Button type="button" variant="secondary" onClick={close} disabled={busy}>
                Not yet
              </Button>
              <Button type="submit" variant="primary" loading={busy}>
                Send them back
              </Button>
            </FormActions>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
