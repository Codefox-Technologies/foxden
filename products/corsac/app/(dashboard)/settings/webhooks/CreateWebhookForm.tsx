"use client";

import { useState } from "react";
import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { CheckboxGroup } from "@/packages/brand/react/Choice";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { webhookEventLabel } from "@/lib/webhooks/labels";
import { createWebhookAction } from "../actions";
import { formMessage } from "../form-message";
import OneTimeSecret from "../OneTimeSecret";
import s from "../settings.module.css";

// Named once, so ActionForm reads the secret off its state type.
const createWebhook = guard("Could not add the endpoint", createWebhookAction);

/**
 * Register an endpoint. The SSRF guard runs server-side at registration, so
 * an unroutable host comes back as this form's refusal rather than a throw.
 *
 * The event list arrives as a prop rather than an import: WEBHOOK_EVENTS
 * lives in lib/webhooks/service, which pulls in node:dns — server-only.
 */
export default function CreateWebhookForm({ events }: { events: string[] }) {
  const [secret, setSecret] = useState<string | null>(null);

  return (
    <ActionForm
      action={createWebhook}
      className={s.fields}
      messageAt="end"
      renderMessage={formMessage}
      onSubmit={() => setSecret(null)}
      onSuccess={(state) => setSecret(state.secret ?? null)}
      footer={
        <FormActions className={s.actions}>
          <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Registering…">
            Register endpoint
          </SubmitButton>
        </FormActions>
      }
    >
      {secret && <OneTimeSecret title="Endpoint registered" label="Signing secret" secret={secret} />}
      <Field
        className={s.field}
        label="Endpoint URL"
        hint="Public https endpoints only. Every delivery is signed with a secret shown once, after you register."
        required
      >
        <Input name="url" type="url" placeholder="https://example.com/hooks/corsac" autoComplete="off" />
      </Field>
      {/* The words lead; the event name an integration matches on follows in code. */}
      <CheckboxGroup
        className={s.events}
        legend="Events"
        name="events"
        defaultValue={["document.completed"]}
        options={events.map((event) => ({ value: event, label: (
            <>
              {webhookEventLabel(event)} <code className="fx-code">{event}</code>
            </>
          ),
        }))}
      />
    </ActionForm>
  );
}
