"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card } from "@/packages/brand/react/controls";
import { Switch } from "@/packages/brand/react/Choice";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

export function CloseFormButton({
  status,
  close,
  reopen,
}: {
  status: string;
  close: () => Promise<void>;
  reopen: () => Promise<{ error?: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const live = status === "published";
  if (!live && status !== "closed") return null;

  function confirm() {
    startTransition(async () => {
      try {
        if (live) await close();
        else {
          const result = await reopen();
          if (result.error) {
            setOpen(false);
            toastError("Form not reopened", result.error);
            return;
          }
        }
        setOpen(false);
        toast(live ? "Form closed" : "Form reopened", { tone: "success" });
        router.refresh();
      } catch (err) {
        if (isRedirect(err)) throw err;
        setOpen(false);
        toastError(live ? "Form not closed" : "Form not reopened", err);
      }
    });
  }

  return (
    <>
      <Button type="button" variant={live ? "danger" : "secondary"} disabled={pending} onClick={() => setOpen(true)}>
        <Icon name={live ? "lock" : "globe"} />
        {live ? "Close form" : "Reopen form"}
      </Button>
      <ConfirmDialog
        open={open}
        tone={live ? "danger" : "primary"}
        title={live ? "Close this form?" : "Reopen this form?"}
        message={live
          ? "The link stays the same but shows that the form is closed, and no new answers are taken. People who already started can still send theirs. You can reopen it here at any time."
          : "Anyone with the link can answer again, on the version that was live when you closed it. Changes you made in the builder since then stay unpublished."}
        confirmLabel={live ? "Close form" : "Reopen form"}
        busy={pending}
        busyLabel={live ? "Closing…" : "Reopening…"}
        onConfirm={confirm}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}

/** Test mode as a switch on Share: what it does, and the way out of it, in one row. Applies at once. */
export function TestModeRow({ initialEnabled, setTestMode }: { initialEnabled: boolean; setTestMode: (enabled: boolean) => Promise<{ error?: string }> }) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function change(next: boolean): void {
    setEnabled(next);
    startTransition(async () => {
      try {
        const result = await setTestMode(next);
        if (!result.error) {
          toast(next ? "Test mode on" : "Test mode off", { tone: "success", description: next ? undefined : "New answers now count." });
          router.refresh();
          return;
        }
        setEnabled(!next);
        toastError("Test mode not changed. It is back as it was.", result.error);
      } catch (err) {
        if (isRedirect(err)) throw err;
        setEnabled(!next);
        toastError("Test mode not changed. It is back as it was.", err);
      }
    });
  }

  return (
    <SettingsRow
      id="share-test-mode"
      label="Test mode"
      hint={enabled
        ? "On: answers are not counted and are deleted every night. Notification emails and webhooks still go, marked as tests; leads and auto-replies are skipped. Turn it off before you send the link out."
        : "Off: every answer counts. Turn it on to try the form without keeping what you send."}
      control={<Switch checked={enabled} disabled={pending} onCheckedChange={change} aria-label="Test mode" />}
    />
  );
}

/** One line, only on a form that still has an address of its own stored for personal links, with the way off it. */
export function OwnLinkRow({ template, used, clear }: { template: string; used: boolean; clear: () => Promise<{ error?: string }> }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function confirm() {
    startTransition(async () => {
      try {
        const result = await clear();
        setOpen(false);
        if (result.error) {
          toastError("Personal links not changed", result.error);
          return;
        }
        toast("Personal links open on the hosted page", { tone: "success" });
        router.refresh();
      } catch (err) {
        if (isRedirect(err)) throw err;
        setOpen(false);
        toastError("Personal links not changed", err);
      }
    });
  }

  return (
    <Card>
      <SettingsRow
        label={used ? "Personal links open on your own site" : "Personal links open on the hosted page"}
        hint={used
          ? <code className="fx-code break-all">{template}</code>
          : <>This form also has <code className="fx-code break-all">{template}</code> stored, which is not used: its site is not one of the allowed origins below.</>}
        control={<Button type="button" size="sm" disabled={pending} onClick={() => setOpen(true)}>{used ? "Use the hosted page" : "Forget this address"}</Button>}
      />
      <ConfirmDialog
        open={open}
        tone="primary"
        title={used ? "Use the hosted page?" : "Forget this address?"}
        message={used
          ? "New invitations and reminders will open the form on this server instead of your site. Links already sent keep working. The address cannot be set again here."
          : "Personal links stay on the hosted page, whichever sites you allow. The address cannot be set again here."}
        confirmLabel={used ? "Use the hosted page" : "Forget it"}
        busy={pending}
        busyLabel="Saving…"
        onConfirm={confirm}
        onCancel={() => setOpen(false)}
      />
    </Card>
  );
}
