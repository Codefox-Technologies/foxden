"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import NextLink from "next/link";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Tabs } from "@/packages/brand/react/Tabs";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { PageHead } from "@/components/shell/PageHead";
import { StateMark } from "@/components/moments/StateMark";
import type { GuideState } from "@/lib/guides/guides";
import { guideStateMark } from "./states";
import "./guides.css";

const LINE: Record<GuideState, string> = {
  live: "Takes requests wherever it is offered: people who give their address get its file by email.",
  no_file: "On, but it takes requests only once it has a file.",
  waiting: "Switched off: a tool asks for it to take requests, and it waits for a person.",
  switched_off: "Switched off: it takes no requests until a person turns it on.",
  archived: "Archived: where it is offered, it says it is no longer offered.",
};

/** Anyone who can use Growth may archive a guide; nothing holds it. */
export function GuideHead({
  id,
  name,
  state,
  switchedOffAt = null,
  current,
  requests,
  archive,
  restore,
}: {
  id: string;
  name: string;
  state: GuideState;
  /** When it was switched off, said beside its mark while it is. */
  switchedOffAt?: string | null;
  current: "guide" | "requests";
  requests: number;
  archive: () => Promise<ActionState>;
  restore: () => Promise<ActionState>;
}) {
  const confirm = useConfirm();
  const run = async (act: () => Promise<ActionState>) => {
    const done = await answerOf(act());
    if (done?.error) toastError("That did not work", done.error);
    else if (done?.notice) toast(done.notice, { tone: "success" });
  };
  return (
    <PageHead
      composition="record"
      eyebrow={
        <span className="growth-trail">
          <NextLink href="/guides">Guides</NextLink>
        </span>
      }
      title={name}
      description={LINE[state]}
      // Any person who can use Growth decides a guide's ask, and only a person opens this page.
      state={<StateMark {...guideStateMark(state, true, switchedOffAt)} />}
      band={
        <Tabs
          label="This guide"
          value={current}
          items={[
            { value: "guide", label: "Guide", href: `/guides/${id}` },
            { value: "requests", label: "Requests", href: `/guides/${id}?show=requests`, count: requests },
          ]}
        />
      }
      actions={
        state === "archived" ? (
          <Button leading={<Icon name="archive-restore" />} onClick={() => void run(restore)}>
            Bring it back
          </Button>
        ) : (
          <Button
            leading={<Icon name="archive" />}
            onClick={async () => {
              if (!(await confirm({ title: `Archive ${name}?`, message: "It takes no more requests, and wherever it is offered it says it is no longer offered. Its files stay.", confirmLabel: "Archive" }))) return;
              await run(archive);
            }}
          >
            Archive
          </Button>
        )
      }
    />
  );
}
