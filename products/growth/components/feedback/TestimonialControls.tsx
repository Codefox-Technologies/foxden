"use client";

import { useState } from "react";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { HEAD } from "@/lib/brand/head";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox, RadioGroup, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { NAME_AS_COPY, TESTIMONIAL_COPY, TESTIMONIAL_LIMITS } from "@/lib/feedback/words";

/** Saved waiting for their agreement. */
export function AddTestimonial({ action, contacts, disabledReason }: { action: (prev: ActionState, form: FormData) => Promise<ActionState>; contacts: Array<{ id: string; name: string }>; disabledReason?: string }) {
  const [open, setOpen] = useState(false);
  if (disabledReason) {
    return (
      <Button disabled title={disabledReason}>
        <Icon name="plus" /> Add a testimonial
      </Button>
    );
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass({ variant: "secondary" })}>
        <Icon name="plus" /> Add a testimonial
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>Add a testimonial</DialogTitle>
        <DialogDescription className="growth-dialog-desc">Words a customer said to you, on a call or by email. They wait for the customer's agreement: send them the link on the testimonial's page.</DialogDescription>
        <ActionForm
          action={action}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Adding…">
                Add it
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">
            <Field label="Their words" hint="As they said them. They can change them before they agree." required>
              <Textarea name="text" rows={4} maxLength={TESTIMONIAL_LIMITS.text} showCount required />
            </Field>
            <Field label="Their name" required>
              <Input name="authorName" maxLength={TESTIMONIAL_LIMITS.name} required autoComplete="off" />
            </Field>
            <Field label="A line under the name" hint="Their company or role." optional>
              <Input name="detail" maxLength={TESTIMONIAL_LIMITS.detail} autoComplete="off" />
            </Field>
            <RadioGroup name="nameAs" legend="Show the name as" defaultValue="full" orientation="horizontal" options={(["full", "initial", "none"] as const).map((v) => ({ value: v, label: NAME_AS_COPY[v] }))} />
            <Field label="Their contact" optional>
              <Select name="contactId" defaultValue="">
                <option value="">Not a contact</option>
                {contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** Only an agreed one. */
export function FeaturedSwitch({ featured, disabled, set, compact = false }: { featured: boolean; disabled: boolean; set: (on: boolean) => Promise<ActionState>; compact?: boolean }) {
  const [on, setOn] = useState(featured);
  return (
    <Switch
      label="Featured"
      checked={on}
      disabled={disabled}
      description={compact ? undefined : TESTIMONIAL_COPY.featuredHint}
      title={compact ? TESTIMONIAL_COPY.featuredHint : undefined}
      onCheckedChange={async (next: boolean) => {
        setOn(next);
        const done = await answerOf(set(next));
        if (done?.error) {
          setOn(!next);
          toastError("That did not work", done.error);
        } else if (done?.notice) toast(done.notice, { tone: "success" });
      }}
    />
  );
}

/** A note is required. */
export function WithdrawTestimonial({ action }: { action: (prev: ActionState, form: FormData) => Promise<ActionState> }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass({ variant: "secondary" })}>Withdraw on their behalf</DialogTrigger>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>Withdraw this testimonial?</DialogTitle>
        <DialogDescription className="growth-dialog-desc">Its words may no longer be used anywhere, and everyone who can manage {HEAD.place} is told. The customer can agree again from their own page.</DialogDescription>
        <ActionForm
          action={action}
          onSuccess={(state) => {
            setOpen(false);
            toast(state.notice ?? "Withdrawn", { tone: "success" });
          }}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "danger" })} pendingLabel="Withdrawing…">
                Withdraw it
              </SubmitButton>
            </FormActions>
          }
        >
          <Field label="Why" hint="For example: they asked by email on 3 December." required>
            <Input name="note" maxLength={TESTIMONIAL_LIMITS.note} required autoComplete="off" />
          </Field>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function WaitingWords({ action, values }: { action: (prev: ActionState, form: FormData) => Promise<ActionState>; values: { text: string; authorName: string; detail: string } }) {
  return (
    <ActionForm
      action={action}
      onSuccess={(state) => toast(state.notice ?? "Saved", { tone: "success" })}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
            Save the words
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <Field label="Their words" required>
          <Textarea name="text" defaultValue={values.text} rows={4} maxLength={TESTIMONIAL_LIMITS.text} showCount required />
        </Field>
        <Field label="Their name" required>
          <Input name="authorName" defaultValue={values.authorName} maxLength={TESTIMONIAL_LIMITS.name} required autoComplete="off" />
        </Field>
        <Field label="A line under the name" optional>
          <Input name="detail" defaultValue={values.detail} maxLength={TESTIMONIAL_LIMITS.detail} autoComplete="off" />
        </Field>
      </div>
    </ActionForm>
  );
}

/** Recorded with the person's name and the time. */
export function QuotableTick({ action }: { action: (prev: ActionState, form: FormData) => Promise<ActionState> }) {
  return (
    <ActionForm
      action={action}
      onSuccess={(state) => toast(state.notice ?? "Recorded", { tone: "success" })}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Recording…">
            {TESTIMONIAL_COPY.tickButton}
          </SubmitButton>
        </FormActions>
      }
    >
      <Checkbox name="quotable" value="yes" required label={TESTIMONIAL_COPY.tickWording} description={TESTIMONIAL_COPY.tickHint} />
    </ActionForm>
  );
}
