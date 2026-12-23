"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";

export function SenderPicker({ value, senders, save }: { value: string | null; senders: Array<{ id: string; label: string }>; save: (senderId: string) => Promise<ActionState> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Field label="From" required hint={pending ? "Saving…" : "Who readers see it came from, and where their replies go."}>
      <Select
        value={value ?? ""}
        onChange={(e) => {
          const next = e.currentTarget.value;
          start(async () => {
            const done = await answerOf(save(next));
            if (done.error) toastError("The sender was not changed", done.error);
            else toast("Sender changed.", { tone: "success" });
            router.refresh();
          });
        }}
        search={false}
      >
        <option value="" disabled>
          Choose a sender
        </option>
        {senders.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function PastCapSwitch({ value, cap, save }: { value: boolean; cap: string | null; save: (on: boolean) => Promise<ActionState> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // The switch moves on the press and holds still until the save answers; a refusal puts it back.
  const [on, setOn] = useState(value);
  useEffect(() => setOn(value), [value]);
  return (
    <Switch
      checked={on}
      label="Send even to people at the frequency cap"
      readOnly={pending}
      description={`${cap ? `The limit is ${cap}.` : "The frequency cap is off now."} Off: someone at it when their copy comes is not sent it. On: they get it, and it still counts.`}
      onCheckedChange={(next) => {
        setOn(next);
        start(async () => {
          const done = await answerOf(save(next));
          if (done.error) {
            setOn(!next);
            toastError("It was not changed", done.error);
          } else toast("Saved.", { tone: "success" });
          router.refresh();
        });
      }}
    />
  );
}

/** The campaign as it stands, to the person asking and nobody else. */
export function TestToMe({ send, disabled, reason }: { send: () => Promise<ActionState>; disabled: boolean; reason: string | null }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="growth-stack-tight">
      <span>
        <Button
          disabled={disabled}
          loading={busy}
          loadingLabel="Sending…"
          leading={<Icon name="mail" />}
          onClick={async () => {
            setBusy(true);
            try {
              const done = await answerOf(send());
              if (done.error) toastError("No test was sent", done.error);
              else if (done.notice) toast(done.notice, { tone: "success" });
            } finally {
              setBusy(false);
            }
          }}
        >
          Send me a test
        </Button>
      </span>
      {reason ? <span className="growth-muted">{reason}</span> : null}
    </div>
  );
}
