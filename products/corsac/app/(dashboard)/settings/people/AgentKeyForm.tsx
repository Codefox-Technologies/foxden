"use client";

import { useState } from "react";
import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { Select } from "@/packages/brand/react/controls";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { KeyExpiryField } from "../api-keys/CreateApiKeyForm";
import { createAgentKeyAction } from "../actions";
import { formMessage } from "../form-message";
import OneTimeSecret from "../OneTimeSecret";
import s from "../settings.module.css";

// Named once, so ActionForm reads the secret off its state type.
const createKey = guard("Could not create the agent key", createAgentKeyAction);

/**
 * Mint a key for an agent (0033). The key acts as the agent, and the plaintext
 * comes back once, in this response only.
 */
export default function AgentKeyForm({ agents }: { agents: { id: string; name: string; email: string }[] }) {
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
      {secret && <OneTimeSecret title="Key created for the agent" label="Agent key" secret={secret} />}
      <Field className={s.field} label="Agent">
        <Select name="agentId" defaultValue={agents[0]?.id}>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.email})
            </option>
          ))}
        </Select>
      </Field>
      <Field
        className={s.field}
        label="Label"
        hint="Who holds the key. It is listed on API keys, where it is revoked."
        required
      >
        <Input name="label" placeholder="Fennec" autoComplete="off" />
      </Field>
      <Field className={s.field} label="Scope">
        <Select name="scope" defaultValue="full">
          <option value="full">Full access (create and send documents)</option>
          <option value="read">Read-only (GET requests)</option>
        </Select>
      </Field>
      <KeyExpiryField />
    </ActionForm>
  );
}
