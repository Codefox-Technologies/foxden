"use client";

import { guard } from "@/lib/attempt";
import { ApiKeyForm } from "@/packages/brand/react/ApiKeyForm";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { createApiKeyAction } from "../actions";
import s from "../settings.module.css";

// Named once, so the form reads the secret off its state type.
const createKey = guard("Could not create the API key", createApiKeyAction);

export default function CreateApiKeyForm() {
  return (
    <ApiKeyForm
      action={createKey}
      labelHint="What this key is for. It appears in this list only, never in the key itself."
      labelPlaceholder="Zapier"
      scopeHint="Read-only keys can list and download but change nothing. Choose the narrowest scope the integration needs."
      scopes={[
        { value: "read", label: "Read-only (GET requests)" },
        { value: "full", label: "Full access (create, send, void, manage webhooks)" },
      ]}
    >
      <KeyExpiryField />
    </ApiKeyForm>
  );
}

/** 90 days unless chosen otherwise, so a key nobody remembers does not work forever. */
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
