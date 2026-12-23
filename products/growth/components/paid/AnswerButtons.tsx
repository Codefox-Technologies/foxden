"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** How they agreed is required for a yes, kept as the proof; a note is optional for a no. */
export function AnswerButtons({ who, words, answer, yes, no }: { who: string; words: string; answer: "yes" | "no" | null; yes: Run; no: Run }) {
  return (
    <div className="growth-actions">
      {answer !== "yes" ? (
        <AnswerDialog
          label="Record a yes"
          title={`${who} said yes to ads`}
          line="A yes is the person's own. Say how they agreed: it is kept as the proof, with the words below."
          words={words}
          note={{ label: "How they agreed", hint: "For example: Told us on a call on 3 December.", required: true }}
          submit="Record the yes"
          action={yes}
        />
      ) : null}
      {answer !== "no" ? (
        <AnswerDialog
          label="Record a no"
          title={`${who} said no to ads`}
          line="They are left out of every audience and conversion from now on, and taken out of any audience they are in."
          note={{ label: "Note", hint: "For example: Asked on the phone not to be shown our ads.", required: false }}
          submit="Record the no"
          action={no}
        />
      ) : null}
    </div>
  );
}

function AnswerDialog({ label, title, line, words, note, submit, action }: { label: string; title: string; line: string; words?: string; note: { label: string; hint: string; required: boolean }; submit: string; action: Run }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass({ variant: "secondary", size: "sm" })}>{label}</DialogTrigger>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="growth-dialog-desc">{line}</DialogDescription>
        <ActionForm
          action={action}
          onSuccess={(state) => {
            setOpen(false);
            toast(state.notice ?? "Recorded.", { tone: "success" });
          }}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Recording…">
                {submit}
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack-tight">
            {words ? <blockquote className="growth-ads-words">{words}</blockquote> : null}
            <Field label={note.label} hint={note.hint} optional={!note.required} required={note.required}>
              <Textarea name="note" rows={2} maxLength={500} required={note.required} />
            </Field>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
