"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { PageHead } from "@/components/shell/PageHead";
import { StateMark } from "@/components/moments/StateMark";
import type { SiteState } from "@/lib/sites/sites";
import { siteStateMark } from "./states";
import "./sites.css";
import { HEAD } from "@/lib/brand/head";

const LINE: Record<SiteState, string> = {
  live: "On: the pages of your website that carry its line show the forms and guides it lists.",
  waiting: `Switched off: a tool asks to turn it on, and it waits for a person who can manage ${HEAD.place}.`,
  switched_off: `Switched off: your website shows nothing from it until a person who can manage ${HEAD.place} turns it on.`,
  archived: "Archived: your website shows nothing from it.",
};

/**
 * Switch off is anyone's, never held; Turn on is a manager's, and only when no tool's ask waits (its
 * card answers that).
 */
export function SiteHead({
  name,
  state,
  manage,
  asked,
  turnOn,
  turnOff,
  archive,
  restore,
}: {
  name: string;
  state: SiteState;
  manage: boolean;
  /** A tool's ask waits: its card turns the site on. */
  asked: boolean;
  turnOn: () => Promise<ActionState>;
  turnOff: () => Promise<ActionState>;
  archive: () => Promise<ActionState>;
  restore: () => Promise<ActionState>;
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (what: string, act: () => Promise<ActionState>) => {
    setBusy(what);
    try {
      const done = await answerOf(act());
      if (done?.error) toastError("That did not work", done.error);
      else if (done?.notice) toast(done.notice, { tone: "success" });
    } finally {
      setBusy(null);
    }
  };
  const actions =
    state === "archived" ? (
      <Button leading={<Icon name="archive-restore" />} loading={busy === "restore"} onClick={() => void run("restore", restore)}>
        Bring it back
      </Button>
    ) : (
      <>
        <Button
          leading={<Icon name="archive" />}
          loading={busy === "archive"}
          onClick={async () => {
            if (!(await confirm({ title: `Archive ${name}?`, message: "Your website shows nothing from it. Its line can stay on your pages: it simply draws nothing.", confirmLabel: "Archive" }))) return;
            await run("archive", archive);
          }}
        >
          Archive
        </Button>
        {state === "live" ? (
          <Button
            leading={<Icon name="pause" />}
            loading={busy === "off"}
            onClick={async () => {
              if (!(await confirm({ title: `Switch ${name} off?`, message: `Its forms and guides leave your website at once, and take nothing from it, until a person who can manage ${HEAD.place} turns it on again.`, confirmLabel: "Switch off" }))) return;
              await run("off", turnOff);
            }}
          >
            Switch off
          </Button>
        ) : manage && !asked ? (
          <Button
            variant="primary"
            leading={<Icon name="play" />}
            loading={busy === "on"}
            onClick={async () => {
              if (!(await confirm({ title: `Turn ${name} on?`, message: "The pages of your website that carry its line show its forms and guides at once.", confirmLabel: "Turn on", tone: "primary" }))) return;
              await run("on", turnOn);
            }}
          >
            Turn on
          </Button>
        ) : null}
      </>
    );
  return <PageHead composition="record" back={{ href: "/sites", label: "On your site" }} title={name} description={LINE[state]} state={<StateMark {...siteStateMark(state, manage)} />} actions={actions} />;
}
