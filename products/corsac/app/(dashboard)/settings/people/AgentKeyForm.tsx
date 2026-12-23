"use client";

import { guard } from "@/lib/attempt";
import { SecretForm } from "@/packages/brand/react/ApiKeyForm";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { KeyExpiryField } from "../api-keys/CreateApiKeyForm";
import { createAgentKeyAction } from "../actions";

// Named once, so the form reads the secret off its state type.
const createKey = guard("Could not create the agent key", createAgentKeyAction);

export default function AgentKeyForm({ agents }: { agents: { id: string; name: string; email: string }[] }) {
  return (
    <SecretForm action={createKey} submit="Create key" pending="Creating…" created="Key created for the agent.">
      <Field label="Agent">
        <Select name="agentId" defaultValue={agents[0]?.id}>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.email})
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Label" hint="Who holds the key. It is listed on API keys, where it is revoked." required>
        <Input name="label" placeholder="Fennec" autoComplete="off" />
      </Field>
      <Field label="Scope">
        <Select name="scope" defaultValue="full">
          <option value="full">Full access (create and send documents)</option>
          <option value="read">Read-only (GET requests)</option>
        </Select>
      </Field>
      <KeyExpiryField />
    </SecretForm>
  );
}
