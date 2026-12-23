"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";

type Run = (id: string) => Promise<ActionState>;

const ACTS = {
  pause: { label: "Pause", icon: "pause" },
  resume: { label: "Resume", icon: "play" },
  duplicate: { label: "Duplicate", icon: "copy" },
  archive: { label: "Archive", icon: "archive" },
} as const;

/**
 * Pause is anyone's, never held; Resume is for a person who can manage the app; Archive is a manager's,
 * once nobody is in it. Each its own head button, so a phone's head folds them behind More.
 */
export function SequenceAction({ act, id, name, run: action }: { act: keyof typeof ACTS; id: string; name: string; run: Run }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  async function run() {
    if (
      act === "archive" &&
      !(await confirm({
        title: `Archive ${name}?`,
        message: "Nobody can be in it or waiting to go in. What went, went, and its results stay; Duplicate makes a new draft of it.",
        confirmLabel: "Archive it",
        cancelLabel: "Keep it",
        tone: "danger",
      }))
    )
      return;
    setBusy(true);
    try {
      const done = await answerOf(action(id), act === "archive" ? `${name} is archived.` : act === "duplicate" ? "Duplicated. This is the copy." : undefined);
      if (done?.error) return toastError("That did not work", done.error);
      if (done?.notice) toast(done.notice, { tone: "success" });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button onClick={() => void run()} loading={busy} leading={<Icon name={ACTS[act].icon} />}>
      {ACTS[act].label}
    </Button>
  );
}
