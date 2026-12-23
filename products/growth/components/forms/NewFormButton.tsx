"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { FORM_LIMITS } from "@/lib/forms/words";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * A name step before a form is made: a new form takes sign-ups as soon as it exists, so nothing is made on one press.
 * The dialog asks its name, says what happens, and Make opens the form's record.
 */
function NameStep({ action, label, icon, variant, title, says, placeholder, make, pending, openNow = false }: { action: Run; label: string; icon: string; variant: "primary" | "secondary" | "ghost"; title: string; says: string; placeholder: string; make: string; pending: string; openNow?: boolean }) {
  const [open, setOpen] = useState(openNow);
  // An empty name (or only spaces) is said on its field, never by the browser's bubble, and nothing is made.
  const [missing, setMissing] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) setMissing(false); }}>
      <Button type="button" variant={variant} onClick={() => setOpen(true)}>
        <Icon name={icon as "plus"} /> {label}
      </Button>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{says}</DialogDescription>
        <div className="growth-dialog-body">
          <ActionForm
            action={action}
            messageAt="end"
            onSubmit={(event) => {
              const name = new FormData(event.currentTarget).get("name");
              if (String(name ?? "").trim()) return;
              event.preventDefault();
              setMissing(true);
              event.currentTarget.querySelector<HTMLInputElement>("input[name=name]")?.focus();
            }}
            footer={
              <FormActions>
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel={pending}>
                  {make}
                </SubmitButton>
              </FormActions>
            }
          >
            <Field label="Name" required hint="People see it in their confirmation email." error={missing ? "Give it a name first." : undefined}>
              <Input name="name" maxLength={FORM_LIMITS.name} placeholder={placeholder} required={false} data-autofocus="" onChange={() => missing && setMissing(false)} />
            </Field>
          </ActionForm>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** New form: its name first, then a form Pampas makes and shows, opened on its record. */
export function NewFormButton({ action, variant = "primary", openNow }: { action: Run; variant?: "primary" | "secondary"; /** Open as the page opens: "New" was already pressed, in a campaign. */ openNow?: boolean }) {
  return (
    <NameStep
      action={action}
      title="New form"
      says="The form is made for you in Forms. It takes sign-ups as soon as it is made, and you change what it asks and says there."
      placeholder="Newsletter sign-up"
      make="Make the form"
      pending="Making it…"
      label="New form"
      icon="plus"
      variant={variant}
      openNow={openNow}
    />
  );
}

/** Connect a Pampas form: its name first, then a form of kind pampas, opened where it says how to finish in Pampas. */
export function ConnectPampasForm({ action }: { action: Run }) {
  return (
    <NameStep
      action={action}
      title="Connect a form"
      says="People who agree on a form you have in Forms join your list through it. Next you choose the topics, then finish in Forms."
      placeholder="Event sign-ups"
      make="Connect it"
      pending="Connecting…"
      label="Connect a form"
      icon="link-2"
      variant="ghost"
    />
  );
}
