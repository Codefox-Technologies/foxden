"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** Start says exactly what leaves, and carries the fingerprint the page was drawn with. */
export function DecideDialog({
  label,
  title,
  sentence,
  submit,
  action,
  fields = {},
  note,
  primary = false,
  tone,
  open: openProp,
  onOpenChange,
}: {
  label: string;
  title: string;
  sentence: string;
  submit: string;
  action: Run;
  fields?: Record<string, string>;
  /** An optional note, or a required reason. */
  note?: { label: string; hint: string; required: boolean; name: string };
  primary?: boolean;
  tone?: "danger";
  /** Opened from elsewhere (a row's menu): then it draws no button of its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : own;
  const setOpen = (next: boolean) => (controlled ? onOpenChange?.(next) : setOwn(next));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {controlled ? null : <DialogTrigger className={buttonClass({ variant: primary ? "primary" : tone === "danger" ? "danger" : "secondary" })}>{label}</DialogTrigger>}
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="growth-dialog-desc">{sentence}</DialogDescription>
        <ActionForm
          action={action}
          onSuccess={(state) => {
            setOpen(false);
            // The action revalidates the page, which then draws its new state.
            toast(state.notice ?? "Done.", { tone: "success" });
          }}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: tone === "danger" ? "danger" : "primary" })} pendingLabel="One moment…">
                {submit}
              </SubmitButton>
            </FormActions>
          }
        >
          {Object.entries(fields).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          {note ? (
            <Field label={note.label} hint={note.hint} optional={!note.required} required={note.required}>
              <Textarea name={note.name} rows={2} maxLength={1000} required={note.required} />
            </Field>
          ) : null}
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function DestinationActions({ name, dialog }: { name: string; dialog: Omit<Parameters<typeof DecideDialog>[0], "open" | "onOpenChange"> }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(0);
  return (
    <>
      <RowActions
        label={`Actions for ${name}`}
        actions={[
          {
            label: dialog.label,
            icon: <Icon name="trash" />,
            tone: "danger",
            run: () => {
              setOpened((n) => n + 1);
              setOpen(true);
            },
          },
        ]}
      />
      <DecideDialog key={opened} {...dialog} open={open} onOpenChange={setOpen} />
    </>
  );
}

export function PressButton({ label, action, primary = false }: { label: string; action: () => Promise<ActionState>; primary?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant={primary ? "primary" : "secondary"}
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const done = await answerOf(action());
          toast(done.error ?? done.notice ?? "Done.", { tone: done.error ? "danger" : "success" });
        } finally {
          setBusy(false);
        }
      }}
    >
      {label}
    </Button>
  );
}
