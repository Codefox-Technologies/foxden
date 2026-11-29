"use client";

import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import { createAgentIdentityAction } from "@/app/(console)/actions";
import { ActionForm } from "@/components/action-form";
import { Field, Input, Select } from "@/components/ui";

/**
 * Add an agent: an assistant with access of its own and a person answerable for it. Opened from People's heading,
 * because it is done rarely and a form left open above the table pushed the people a screen down.
 */
export function AddAgent({ owners, emailExample }: { owners: ReadonlyArray<{ id: string; name: string | null; email: string }>; emailExample: string }) {
  return (
    <Dialog>
      <DialogTrigger className={buttonClass({ variant: "secondary" })}>
        <Icon name="bot" />
        Add agent
      </DialogTrigger>
      <DialogContent closeLabel="Close">
        <DialogTitle>Add an agent</DialogTitle>
        <DialogDescription>An assistant that works under its own name. Give it access from its record.</DialogDescription>
        <ActionForm action={createAgentIdentityAction} submitLabel="Create agent" tone="primary" className="mt-4">
          <div className="grid gap-4">
            <Field label="Name" hint="Shown beside everything it does.">
              <Input name="name" required maxLength={200} placeholder="Fox" autoComplete="off" />
            </Field>
            <Field label="Email" hint="Not a mailbox. Use a domain nobody signs in with.">
              <Input name="email" type="email" required maxLength={320} placeholder={emailExample} autoComplete="off" />
            </Field>
            <Field label="Owner" hint="Answerable for it.">
              <Select name="ownerIdentityId" required defaultValue="">
                <option value="" disabled>
                  Select a person
                </option>
                {owners.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name ? `${person.name} · ${person.email}` : person.email}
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
