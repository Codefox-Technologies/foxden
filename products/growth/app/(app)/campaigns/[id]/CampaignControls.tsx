"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Menu, MenuButton, MenuContent, MenuItem } from "@/packages/brand/react/Popover";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { CampaignState } from "@/lib/db/schema";

type Run = (id: string) => Promise<ActionState>;

/** Pause is anyone's, never held; Resume and Cancel are for a person who can manage Growth. */
export function CampaignControls({
  id,
  name,
  state,
  manage,
  pause,
  resume,
  cancel,
  unschedule,
  duplicate,
  saveAsTemplate,
}: {
  id: string;
  name: string;
  state: CampaignState;
  manage: boolean;
  pause: Run;
  resume: Run;
  cancel: Run;
  unschedule: Run;
  duplicate: Run;
  saveAsTemplate: Run;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);

  async function run(what: string, action: Run) {
    setBusy(what);
    try {
      const done = await answerOf(action(id));
      if (done?.error) return toastError("That did not work", done.error);
      if (done?.notice) toast(done.notice, { tone: "success" });
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  // A copy is a new draft: asked first, so a stray press makes nothing.
  async function copy() {
    const ok = await confirm({
      title: `Make a copy of ${name}?`,
      message: "The copy opens as a new draft with the same email and audience. Nothing is sent.",
      confirmLabel: "Make a copy",
      cancelLabel: "Not now",
    });
    if (ok) await run("duplicate", duplicate);
  }

  const live = state === "sending" || state === "paused" || state === "scheduled";
  return (
    <>
      {state === "sending" ? (
        <Button onClick={() => run("pause", pause)} loading={busy === "pause"} leading={<Icon name="pause" />}>
          Pause
        </Button>
      ) : null}
      {manage && state === "paused" ? (
        <Button variant="primary" onClick={() => run("resume", resume)} loading={busy === "resume"} leading={<Icon name="play" />}>
          Resume
        </Button>
      ) : null}
      {manage && state === "scheduled" ? (
        <Button onClick={() => run("unschedule", unschedule)} loading={busy === "unschedule"} leading={<Icon name="pencil" />}>
          Back to draft
        </Button>
      ) : null}
      {manage && live ? (
        <Button
          variant="danger"
          loading={busy === "cancel"}
          leading={<Icon name="x" />}
          onClick={async () => {
            const ok = await confirm({
              title: `Cancel ${name}?`,
              message:
                state === "scheduled"
                  ? "It will not go at its time, and stays cancelled. To change it or its time, use Back to draft instead."
                  : "Nothing more goes; the people still waiting are recorded as not sent. What already went cannot be called back.",
              confirmLabel: "Cancel the email",
              cancelLabel: "Keep it",
              tone: "danger",
            });
            if (ok) await run("cancel", cancel);
          }}
        >
          Cancel
        </Button>
      ) : null}
      <Menu>
        <MenuButton label="More" size="default" />
        <MenuContent>
          <MenuItem onSelect={() => void copy()}>
            <Icon name="copy" /> Duplicate
          </MenuItem>
          <MenuItem onSelect={() => run("template", saveAsTemplate)}>
            <Icon name="layout-template" /> Save as a template
          </MenuItem>
        </MenuContent>
      </Menu>
    </>
  );
}
