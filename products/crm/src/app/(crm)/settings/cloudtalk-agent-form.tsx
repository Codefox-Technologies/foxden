"use client";

import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { PhoneCall } from "lucide-react";
import { Badge, Button, Input } from "@/components/ui";
import { setCloudtalkAgentAction, type CloudtalkAgentState } from "./actions";
import { SettingsRow } from "./components";

/**
 * "CloudTalk click-to-call" — the rep sets their CloudTalk Agent ID here so a
 * click on a phone number rings THEIR CloudTalk phone (then dials the client).
 * Only ever the caller's own row. With no id (or the API off) the call button
 * falls back to the ct+tel: desktop-app link.
 */
export function CloudtalkAgentRow({
  agentId,
  apiConfigured,
}: {
  agentId: string | null;
  apiConfigured: boolean;
}) {
  const tt = useTranslations("common.toast");
  const [state, action, pending] = useActionState<CloudtalkAgentState, FormData>(
    setCloudtalkAgentAction,
    {},
    { saved: tt("saved") },
  );
  const has = Boolean(agentId);

  return (
    <SettingsRow
      icon={PhoneCall}
      title="CloudTalk click-to-call"
      description={
        <>
          {apiConfigured
          ? "Set your CloudTalk Agent ID so a click on a phone number rings your CloudTalk phone, then dials the client. Without it, the call button opens the CloudTalk desktop app instead."
            : "Set your CloudTalk Agent ID (used once click-to-call is switched on). Until then, the call button opens the CloudTalk desktop app."}
          {state.error ? (
            <span className="mt-1 block font-medium text-danger-600" role="alert">{state.error}</span>
          ) : null}
        </>
      }
      status={has ? <Badge tone="good">Set</Badge> : <Badge tone="outline">Not set</Badge>}
      actions={
        <form action={action} className="flex items-center gap-2">
          <Input
            name="agentId"
            defaultValue={agentId ?? ""}
            inputMode="numeric"
            placeholder="Agent ID"
            className="h-8 w-32"
          />
          <Button variant="primary" type="submit" size="sm" loading={pending} loadingLabel="Saving…">Save</Button>
        </form>
      }
    />
  );
}
