"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import type { MailServiceKind, MailServiceSettings, MailServiceUse } from "@/lib/db/schema/delivery";
import { ChangeServiceForm } from "./ServiceForm";
import { HEAD } from "@/lib/brand/head";

type Run = () => Promise<ActionState>;
type FormRun = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface ServiceMenu {
  name: string;
  use: MailServiceUse | null;
  suite: boolean;
  /** What making it the main or the fallback does to the one it replaces, said before a person confirms. */
  replacesMain: string | null;
  replacesFallback: string | null;
  makeMain: Run;
  makeFallback: Run;
  stop: Run;
  check: Run;
  test: Run;
  remove: Run;
}

export function ServiceRowActions({ menu }: { menu: ServiceMenu }) {
  const router = useRouter();
  const after = (run: Run) => async () => {
    const done = await answerOf(run());
    if (!done.error) router.refresh();
    return done.error ? done : undefined;
  };
  return (
    <RowActions
      label={`Actions for ${menu.name}`}
      actions={[
        {
          label: "Make main",
          icon: <Icon name="star" />,
          hidden: menu.use === "main",
          confirm: { title: `Make ${menu.name} the main service?`, message: `Every email ${HEAD.name} sends from now goes through it.${menu.replacesMain ? ` ${menu.replacesMain}` : ""}`, confirmLabel: "Make main", tone: "primary" },
          run: after(menu.makeMain),
          done: `${menu.name} carries ${HEAD.name}'s mail now`,
        },
        {
          label: "Make the fallback",
          icon: <Icon name="life-buoy" />,
          hidden: menu.use === "fallback" || menu.use === "main",
          confirm: { title: `Make ${menu.name} the fallback?`, message: `It takes over only while the main cannot carry mail.${menu.replacesFallback ? ` ${menu.replacesFallback}` : ""}`, confirmLabel: "Make the fallback", tone: "primary" },
          run: after(menu.makeFallback),
          done: `${menu.name} is the fallback now`,
        },
        { label: "Check now", icon: <Icon name="refresh-cw" />, run: after(menu.check), done: `${menu.name} checked` },
        { label: "Send me a test", icon: <Icon name="plane" />, run: after(menu.test), done: "A test went to you" },
        {
          label: "Stop using it",
          icon: <Icon name="pause" />,
          hidden: !menu.use,
          tone: "danger",
          confirm: { title: `Stop using ${menu.name}?`, message: menu.use === "main" ? "The fallback becomes the main at once; with no fallback, every send pauses until you choose one." : "It stops being the fallback at once.", confirmLabel: "Stop using it" },
          run: after(menu.stop),
          done: `${menu.name} is out of use`,
        },
        {
          label: "Remove",
          icon: <Icon name="trash-2" />,
          hidden: menu.suite || Boolean(menu.use),
          tone: "danger",
          confirm: { title: `Remove ${menu.name}?`, message: "Its key is deleted. What it sent keeps its name.", confirmLabel: "Remove" },
          run: after(menu.remove),
          done: `${menu.name} removed`,
        },
      ]}
    />
  );
}

export function ActionButton({ action, label, pending, icon, variant = "secondary", size = "sm" }: { action: FormRun; label: string; pending: string; icon: Parameters<typeof Icon>[0]["name"]; variant?: "secondary" | "primary"; size?: "sm" | "default" }) {
  const router = useRouter();
  return (
    <ActionForm
      action={action}
      onSuccess={(state) => {
        toast(state.notice ?? label, { tone: "success" });
        router.refresh();
      }}
      onError={(state) => toast(label, { tone: "danger", description: state.error })}
      renderMessage={() => null}
    >
      <SubmitButton className={buttonClass({ variant, size })} pendingLabel={pending}>
        <Icon name={icon} /> {label}
      </SubmitButton>
    </ActionForm>
  );
}

/** The secret fields start empty. */
export function ChangeConnection({ action, kind, name, settings, practice }: { action: FormRun; kind: Exclude<MailServiceKind, "suite">; name: string; settings: MailServiceSettings; practice: boolean }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <Icon name="pencil-line" /> Change
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md" closeLabel="Close">
          <DialogTitle>Change {name}</DialogTitle>
          <DialogDescription className="growth-dialog-desc">{HEAD.name} checks it again before it saves anything.</DialogDescription>
          <ChangeServiceForm action={action} kind={kind} name={name} settings={settings} practice={practice} onDone={() => router.refresh()} />
        </DialogContent>
      </Dialog>
    </>
  );
}

export function RemoveService({ name, run }: { name: string; run: Run }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="secondary"
      loading={busy}
      onClick={async () => {
        if (!(await confirm({ title: `Remove ${name}?`, message: "Its key is deleted. What it sent keeps its name.", confirmLabel: "Remove" }))) return;
        setBusy(true);
        const done = await answerOf(run());
        setBusy(false);
        if (done.error) toast("Remove", { tone: "danger", description: done.error });
        else {
          toast(`${name} removed`, { tone: "success" });
          router.push("/settings/sending#services");
        }
      }}
      leading={<Icon name="trash-2" />}
    >
      Remove
    </Button>
  );
}
