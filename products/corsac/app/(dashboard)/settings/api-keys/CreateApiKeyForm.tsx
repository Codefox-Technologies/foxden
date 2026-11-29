"use client";

import { useState } from "react";
import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { Select } from "@/packages/brand/react/controls";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { createApiKeyAction } from "../actions";
import { formMessage } from "../form-message";
import OneTimeSecret from "../OneTimeSecret";
import s from "../settings.module.css";

// Named once, so ActionForm reads the secret off its state type.
const createKey = guard("Could not create the API key", createApiKeyAction);

/** Mint a key. The plaintext comes back once, in this response only. */
export default function CreateApiKeyForm() {
  const [secret, setSecret] = useState<string | null>(null);

  return (
    <ActionForm
      action={createKey}
      className={s.fields}
      messageAt="end"
      renderMessage={formMessage}
      onSubmit={() => setSecret(null)}
      onSuccess={(state) => setSecret(state.secret ?? null)}
      footer={
        <FormActions className={s.actions}>
          <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Creating…">
            Create key
          </SubmitButton>
        </FormActions>
      }
    >
      {secret && <OneTimeSecret title="Key created" label="API key" secret={secret} />}
      <Field
        className={s.field}
        label="Label"
        hint="What this key is for. It appears in this list only, never in the key itself."
        required
      >
        <Input name="label" placeholder="Zapier" autoComplete="off" />
      </Field>
      <Field
        className={s.field}
        label="Scope"
        hint="Read-only keys can list and download but change nothing. Choose the narrowest scope the integration needs."
      >
        <Select name="scope" defaultValue="read">
          <option value="read">Read-only (GET requests)</option>
          <option value="full">Full access (create, send, void, manage webhooks)</option>
        </Select>
      </Field>
      <KeyExpiryField />
    </ActionForm>
  );
}

/**
 * When a new key stops working: 90 days unless chosen otherwise, so a key
 * nobody remembers does not work forever. Never is still a choice. Existing
 * keys keep the expiry they were made with.
 */
export function KeyExpiryField() {
  return (
    <Field className={s.short} label="Expires" hint="Make a replacement before it expires.">
      <Select name="expiresInDays" defaultValue="90">
        <option value="30">In 30 days</option>
        <option value="90">In 90 days</option>
        <option value="365">In a year</option>
        <option value="">Never</option>
      </Select>
    </Field>
  );
}
