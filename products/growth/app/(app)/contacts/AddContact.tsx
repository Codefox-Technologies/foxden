"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox, RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions, FormGrid } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import type { AddContactState } from "./actions";
import { ADD_PERSON_COPY } from "@/lib/fennec/words";

export function AddContact({
  action,
  topics,
  fennec = false,
  primary = false,
}: {
  action: (prev: AddContactState, form: FormData) => Promise<AddContactState>;
  topics: Array<{ id: string; name: string }>;
  fennec?: boolean;
  primary?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState("");
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass({ variant: primary ? "primary" : "secondary" })}>
        <Icon name="user-plus" /> Add a contact
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>Add a contact</DialogTitle>
        <DialogDescription className="growth-dialog-desc">Someone you may mail. Their address is how they are known here, so it can only be one contact.</DialogDescription>
        <ActionForm
          action={action}
          onSuccess={(state) => {
            setOpen(false);
            toast(state.notice ?? "Contact added.", { tone: state.warning ? "danger" : "success" });
            if (state.id) router.push(`/contacts/${state.id}`);
          }}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Adding…">
                Add the contact
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">
            <Field label="Email address" required>
              <Input name="email" type="email" required autoComplete="off" spellCheck={false} />
            </Field>
            <FormGrid>
              <Field label="First name">
                <Input name="firstName" autoComplete="off" />
              </Field>
              <Field label="Last name">
                <Input name="lastName" autoComplete="off" />
              </Field>
            </FormGrid>
            <Field label="Company">
              <Input name="company" autoComplete="off" />
            </Field>
            <Field label="Tags" hint="Separate several with commas.">
              <Input name="tags" autoComplete="off" />
            </Field>
            <Field label="Subscribe them to">
              <Select name="topic" value={topic} onChange={(e) => setTopic(e.currentTarget.value)}>
                <option value="">No topic yet</option>
                {topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            {topic ? (
              <>
                <RadioCards
                  legend="Why may they be mailed?"
                  name="basis"
                  defaultValue="consent"
                  options={[
                    { value: "consent", label: "They asked to hear from us" },
                    { value: "customer", label: "They are an existing customer", description: "Mailed only on topics that reach customers." },
                  ]}
                />
                <Field label="How did they agree?" hint="Kept in their consent history, for example: signed up at our stand on 3 March.">
                  <Textarea name="note" rows={2} maxLength={500} />
                </Field>
              </>
            ) : null}
            {fennec ? <Checkbox name="toFennec" value="true" label={ADD_PERSON_COPY.also} /> : null}
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
