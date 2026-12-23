"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Menu, MenuButton, MenuContent, MenuItem } from "@/packages/brand/react/Popover";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { JourneyState } from "@/lib/db/schema";
import { HEAD } from "@/lib/brand/head";

type Run = (id: string) => Promise<ActionState>;

/**
 * Pause is anyone's, never held; Resume is for a person who can manage the app. Keep it paused stops a
 * journey that paused itself from resuming by itself. Archive is a manager's once it has started;
 * anyone's before.
 */
export function JourneyControls({ id, name, state: serverState, selfPaused, started, manage, pause, resume, archive, duplicate, size = "default" }: { id: string; name: string; state: JourneyState; selfPaused: boolean; started: boolean; manage: boolean; pause: Run; resume: Run; archive: Run; duplicate: Run; size?: "default" | "sm" }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  // Pause and Resume show their new state on the press; a refusal puts the old one back.
  const [optimistic, setOptimistic] = useState<{ from: JourneyState; to: JourneyState } | null>(null);
  const state = optimistic && optimistic.from === serverState ? optimistic.to : serverState;
  // Once the page holds the new state (or any other), the press's guess has done its work.
  useEffect(() => setOptimistic(null), [serverState]);
  async function run(what: string, action: Run, to?: JourneyState) {
    setBusy(what);
    if (to) setOptimistic({ from: serverState, to });
    try {
      const done = await answerOf(action(id), what === "duplicate" ? "Duplicated. This is the copy." : undefined);
      if (done?.error) {
        setOptimistic(null);
        return toastError("That did not work", done.error);
      }
      if (done?.notice) toast(done.notice, { tone: "success" });
      router.refresh();
    } finally {
      setBusy(null);
    }
  }
  const archivable = state !== "archived" && (!started || manage);
  return (
    <>
      {state === "live" ? (
        <Button
          size={size}
          onClick={async () => {
            const ok = await confirm({
              title: `Pause ${name}?`,
              message: `Nothing moves and nobody enters until it is resumed; people in it stay where they are. ${manage ? "You can resume it here." : `A person who can manage ${HEAD.place} resumes it.`}`,
              confirmLabel: "Pause it",
              cancelLabel: "Keep it running",
            });
            if (ok) await run("pause", pause, "paused");
          }}
          loading={busy === "pause"}
          leading={<Icon name="pause" />}
        >
          Pause
        </Button>
      ) : null}
      {state === "paused" && selfPaused && !optimistic ? (
        <Button size={size} onClick={() => run("pause", pause)} loading={busy === "pause"} leading={<Icon name="pause" />}>
          Keep it paused
        </Button>
      ) : null}
      {manage && state === "paused" ? (
        <Button size={size} variant="primary" onClick={() => run("resume", resume, "live")} loading={busy === "resume"} leading={<Icon name="play" />}>
          Resume
        </Button>
      ) : null}
      <Menu>
        <MenuButton label="More" size={size} />
        <MenuContent>
          <MenuItem onSelect={() => run("duplicate", duplicate)}>
            <Icon name="copy" /> Duplicate
          </MenuItem>
          {archivable ? (
            <MenuItem
              onSelect={async () => {
                const ok = await confirm({
                  title: `Archive ${name}?`,
                  message: started
                    ? "Everyone in it, and everyone waiting to enter, leaves it, and its emails not yet handed over are not sent. What went, went; its results stay. It cannot start again: Duplicate makes a new draft of it."
                    : "It never started, so nobody is in it. Its draft is kept, archived.",
                  confirmLabel: "Archive it",
                  cancelLabel: "Keep it",
                  tone: "danger",
                });
                if (ok) await run("archive", archive);
              }}
            >
              <Icon name="archive" /> Archive
            </MenuItem>
          ) : null}
        </MenuContent>
      </Menu>
    </>
  );
}
