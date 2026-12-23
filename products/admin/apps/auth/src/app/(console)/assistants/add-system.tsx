"use client";

import { CheckboxGroup } from "@brand/react/Choice";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { SecretReveal } from "@brand/react/copy";
import type { ActionState } from "@codefox/shared/http/action";
import { useState } from "react";
import { ActionForm } from "@/components/action-form";
import { Field, Input } from "@/components/ui";
import { createEventSubscriptionAction } from "../actions";

/**
 * The signing secret is answered once, so it takes the form's place until the Owner has stored it and closes
 * the dialog.
 */
export function AddSystem({ types }: { types: ReadonlyArray<{ value: string; label: string }> }) {
  const [secret, setSecret] = useState<string | null>(null);
  const [add] = useState(() => async (prev: ActionState, form: FormData): Promise<ActionState> => {
    const next = await createEventSubscriptionAction(prev, form);
    if (!next.notice) return next;
    setSecret(next.notice);
    return {};
  });
  return (
    <Dialog onOpenChange={(open) => { if (!open) setSecret(null); }}>
      <DialogTrigger className={buttonClass({ size: "sm" })}>Add a system</DialogTrigger>
      <DialogContent closeLabel="Close">
        <DialogTitle>{secret ? "Store its signing secret" : "Add a system"}</DialogTitle>
        <DialogDescription>
          {secret ? "The system is added." : "It gets ids, never the content of a record."}
        </DialogDescription>
        {secret ? <div className="mt-4"><SecretReveal secret={secret} note="It checks each message with this secret." /></div> : <ActionForm action={add} submitLabel="Add system" tone="primary" className="mt-4">
          <div className="grid gap-4">
            <Field label="Name">
              <Input name="name" required maxLength={80} placeholder="Sales agent" autoComplete="off" />
            </Field>
            <Field label="Address" hint="https only.">
              <Input name="url" type="url" required placeholder="https://agent.example.com/events" autoComplete="off" />
            </Field>
            {types.length > 0 && <CheckboxGroup name="types" legend="Which events" hint="Tick none for all of them." options={[...types]} />}
          </div>
        </ActionForm>}
      </DialogContent>
    </Dialog>
  );
}
