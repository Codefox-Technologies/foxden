"use client";

import { ActionForm } from "@/components/shell/answers";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import { useState } from "react";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, PasswordInput } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { HEAD } from "@/lib/brand/head";
import type { DestinationKind } from "@/lib/db/schema/destinations";
import { KIND_HOW, KIND_WORDS } from "@/lib/destinations/words";
import type { SecretState } from "@/app/(app)/settings/connections/actions";
import { SecretOnce } from "./SecretOnce";

const KINDS: Array<{ value: DestinationKind; description: string }> = [
  { value: "slack", description: "A channel's incoming webhook." },
  { value: "teams", description: "A channel's Workflows address." },
  { value: "webhook", description: "An address of yours, sent a signed JSON post." },
];

/**
 * A test post goes at once, and it is kept only if the test arrives; a webhook's signing secret is then
 * shown, once.
 */
export function AddDestination({ action, primary }: { action: (prev: SecretState, form: FormData) => Promise<SecretState>; primary: boolean }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<string>("slack");
  const [shown, setShown] = useState<{ name: string; secret: string } | null>(null);
  return (
    <>
      <Button variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        <Icon name="plus" /> Add a destination
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md" closeLabel="Close">
          <DialogTitle>Add a destination</DialogTitle>
          <DialogDescription className="growth-dialog-desc">{`${HEAD.name} sends it a test post at once, and keeps it only if the test arrives.`}</DialogDescription>
          <ActionForm
            action={action}
            closeDialogOnSuccess
            onSuccess={(state) => {
              toast(state.notice ?? "Added", { tone: "success", ...(state.warning ? { description: state.warning } : {}) });
              if (state.secret) setShown({ name: state.name ?? "The webhook", secret: state.secret });
            }}
            footer={
              <FormActions>
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Sending a test…">
                  Add and send a test
                </SubmitButton>
              </FormActions>
            }
          >
            <div className="growth-stack">
              <RadioCards
                legend="Where it posts"
                name="kind"
                value={kind}
                onValueChange={setKind}
                options={KINDS.map((k) => ({ value: k.value, label: KIND_WORDS[k.value], description: k.description, icon: k.value === "webhook" ? <Icon name="webhook" /> : <ServiceMark service={k.value} /> }))}
              />
              <p className="growth-muted">{KIND_HOW[kind as DestinationKind]}</p>
              <Field label="Name" hint="What your team calls it, such as #marketing." required>
                <Input name="name" required maxLength={80} autoComplete="off" />
              </Field>
              <Field label="Address" hint="Pasted here once: it is never shown again." required>
                <PasswordInput name="address" required maxLength={2000} autoComplete="off" spellCheck={false} />
              </Field>
            </div>
          </ActionForm>
        </DialogContent>
      </Dialog>
      {shown ? <SecretOnce name={shown.name} secret={shown.secret} onClose={() => setShown(null)} /> : null}
    </>
  );
}
