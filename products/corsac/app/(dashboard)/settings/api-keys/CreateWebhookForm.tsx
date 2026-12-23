"use client";

import { guard } from "@/lib/attempt";
import { WebhookForm } from "@/packages/brand/react/WebhookForm";
import { webhookEventLabel } from "@/lib/webhooks/labels";
import { createWebhookAction } from "../actions";

// Named once, so the form reads the secret off its state type.
const createWebhook = guard("Could not add the endpoint", createWebhookAction);

/**
 * The events arrive as a prop: WEBHOOK_EVENTS lives in lib/webhooks/service, which pulls in node:dns,
 * server-only.
 */
export default function CreateWebhookForm({ events }: { events: string[] }) {
  return (
    <WebhookForm
      action={createWebhook}
      urlHint="Public https endpoints only. Every delivery is signed with a secret shown once, after you register."
      urlPlaceholder="https://example.com/hooks/corsac"
      defaultEvents={["document.completed"]}
      events={events.map((event) => ({
        value: event,
        label: (
          <>
            {webhookEventLabel(event)} <code className="fx-code">{event}</code>
          </>
        ),
      }))}
    />
  );
}
