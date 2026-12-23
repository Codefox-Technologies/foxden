"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import type { DestinationState } from "@/lib/db/schema/destinations";
import { DESTINATION_COPY } from "@/lib/destinations/words";
import { SecretOnce } from "./SecretOnce";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

function ActionButton({ action, label, pending, icon, variant = "secondary", size = "sm" }: { action: Run; label: string; pending: string; icon: Parameters<typeof Icon>[0]["name"]; variant?: "secondary" | "primary"; size?: "sm" | "default" }) {
  return (
    <ActionForm
      action={action}
      onSuccess={(state) => toast(state.notice ?? label, { tone: "success" })}
      onError={(state) => toast(label, { tone: "danger", description: state.error })}
      renderMessage={() => null}
    >
      <SubmitButton className={buttonClass({ variant, size })} pendingLabel={pending}>
        <Icon name={icon} /> {label}
      </SubmitButton>
    </ActionForm>
  );
}

/** Send a test and Turn off are anyone's; Turn on and Try again are for a person who can manage. */
export function DestinationControls({ state, manage, test, turnOff, turnOn }: { state: DestinationState; manage: boolean; test: Run; turnOff: Run; turnOn: Run }) {
  return (
    <div className="growth-actions">
      <ActionButton action={test} label="Send a test" pending="Sending…" icon="plane" size="default" />
      {state === "off" ? null : <ActionButton action={turnOff} label="Turn off" pending="Turning off…" icon="pause" size="default" />}
      {state !== "on" && manage ? <ActionButton action={turnOn} label={state === "failing" ? "Try again" : "Turn on"} pending={state === "failing" ? "Sending a test…" : "Turning on…"} icon={state === "failing" ? "refresh-cw" : "play"} size="default" /> : null}
    </div>
  );
}

export function DestinationRowActions({ name, state, manage, test, turnOff, turnOn }: { name: string; state: DestinationState; manage: boolean; test: Run; turnOff: Run; turnOn: Run }) {
  const router = useRouter();
  const call = (act: Run, label: string) => async () => {
    const done = await answerOf(act({}, new FormData()));
    if (done.error) return { error: done.error };
    toast(done.notice ?? label, { tone: "success" });
    router.refresh();
    return done;
  };
  const retry = state === "failing";
  return (
    <RowActions
      label={`Actions for ${name}`}
      actions={[
        { label: "Send a test", icon: <Icon name="plane" />, run: call(test, "Send a test") },
        { label: "Turn off", icon: <Icon name="pause" />, run: call(turnOff, "Turn off"), hidden: state === "off" },
        { label: retry ? "Try again" : "Turn on", icon: <Icon name={retry ? "refresh-cw" : "play"} />, run: call(turnOn, retry ? "Try again" : "Turn on"), hidden: state === "on" || !manage },
      ]}
    />
  );
}

/** Asks first (the old one stops at once), then shows the new one, once. */
export function NewSecret({ name, run }: { name: string; run: () => Promise<{ error?: string; secret?: string }> }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  return (
    <>
      <Button
        variant="secondary"
        loading={busy}
        onClick={async () => {
          if (!(await confirm({ title: `Make a new signing secret for ${name}?`, message: "The old one stops working at once: every post from now is signed with the new one, so put it in your receiver straight away.", confirmLabel: "Make a new secret", tone: "primary" }))) return;
          setBusy(true);
          const done = await answerOf(run());
          setBusy(false);
          if (done.error) toast("New signing secret", { tone: "danger", description: done.error });
          else if (done.secret) setSecret(done.secret);
        }}
        leading={<Icon name="key-round" />}
      >
        New signing secret
      </Button>
      {secret ? <SecretOnce name={name} secret={secret} onClose={() => setSecret(null)} /> : null}
    </>
  );
}

export function RemoveDestination({ name, run }: { name: string; run: () => Promise<{ error?: string }> }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="danger"
      loading={busy}
      onClick={async () => {
        if (!(await confirm({ title: `Remove ${name}?`, message: DESTINATION_COPY.removeWarning, confirmLabel: "Remove" }))) return;
        setBusy(true);
        const done = await answerOf(run());
        setBusy(false);
        if (done.error) toast("Remove", { tone: "danger", description: done.error });
        else {
          toast(`${name} removed`, { tone: "success" });
          router.push("/settings/connections");
        }
      }}
      leading={<Icon name="trash-2" />}
    >
      Remove
    </Button>
  );
}

export function TryAgain({ turnOn }: { turnOn: Run }) {
  return <ActionButton action={turnOn} label="Try again" pending="Sending a test…" icon="refresh-cw" />;
}
