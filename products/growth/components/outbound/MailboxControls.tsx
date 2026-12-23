"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf, useHeld } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

type Run = () => Promise<ActionState>;
type FormRun = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface MailboxMenu {
  address: string;
  manager: boolean;
  paused: boolean;
  pause: Run;
  resume: Run;
}

/** Pause is anyone's, never held; Resume is a manager's. */
export function MailboxRowActions({ menu }: { menu: MailboxMenu }) {
  return (
    <RowActions
      label={`Actions for ${menu.address}`}
      actions={[
        {
          label: "Pause",
          icon: <Icon name="pause" />,
          hidden: menu.paused,
          confirm: { title: `Pause ${menu.address}?`, message: "It sends and reads nothing until a person who can manage resumes it on its page.", confirmLabel: "Pause" },
          run: menu.pause,
          done: `${menu.address} paused`,
        },
        { label: "Resume", icon: <Icon name="play" />, hidden: !menu.paused || !menu.manager, run: menu.resume, done: `${menu.address} resumed` },
      ]}
    />
  );
}

/** A blank ceiling is the workspace's. */
export function MailboxLimitsForm({ signature, ceiling, save }: { signature: string; ceiling: number | null; save: FormRun }) {
  const router = useRouter();
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        toast(state.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
            Save
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <Field label="The signature under every message this mailbox sends" hint="Plain text, at most 600 characters. Each line stays a line.">
          <Textarea name="signature" defaultValue={signature} maxLength={600} rows={4} />
        </Field>
        <Field label="This mailbox's own daily ceiling" hint="1 to 100 sends a day. Leave blank to use the workspace's ceiling.">
          <Input name="ceiling" defaultValue={ceiling === null ? "" : String(ceiling)} inputMode="numeric" maxLength={3} />
        </Field>
      </div>
    </ActionForm>
  );
}

/** Pause is anyone's; Resume is for a person who can manage. */
export function MailboxPageActions({ address, manager, paused, pause, resume, remove, connected = true }: { address: string; manager: boolean; paused: boolean; pause: Run; resume: Run; remove: Run; /** A disconnected mailbox is neither paused nor resumed, only connected again or removed. */ connected?: boolean }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [busy, start] = useTransition();
  const held = useHeld(busy);
  const run = (act: Run) => () =>
    start(async () => {
      const done = await answerOf(act());
      if (done.error) toast(address, { tone: "danger", description: done.error });
      else {
        toast(done.notice ?? "Done.", { tone: "success" });
        router.refresh();
      }
    });
  return (
    <div className="growth-actions">
      {paused || !connected ? null : (
        <Button variant="secondary" {...held("pause", run(pause))} leading={<Icon name="pause" />}>
          Pause
        </Button>
      )}
      {paused && manager && connected ? (
        <Button variant="secondary" {...held("resume", run(resume))} leading={<Icon name="play" />}>
          Resume
        </Button>
      ) : null}
      {manager ? (
        <Button
          variant="secondary"
          {...held("remove", async () => {
            if (!(await confirm({ title: `Remove ${address}?`, message: "Its password and tokens are deleted. It sends and reads nothing more, and anyone waiting on it waits for another mailbox.", confirmLabel: "Remove" }))) return;
            start(async () => {
              const done = await answerOf(remove());
              if (done.error) {
                toast("Remove", { tone: "danger", description: done.error });
                return;
              }
              toast(done.notice ?? `${address} removed`, { tone: "success" });
              router.push("/settings/outreach");
            });
          })}
          leading={<Icon name="trash-2" />}
        >
          Remove
        </Button>
      ) : null}
    </div>
  );
}
