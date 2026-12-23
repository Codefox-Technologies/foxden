"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { startScoringAction, turnScoringOffAction } from "@/app/(app)/scores/actions";
import { SCORES_COPY } from "@/lib/scoring/words";

export function SetUpScoring({ starter }: { starter: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="primary"
      loading={busy}
      leading={<Icon name="gauge" />}
      onClick={async () => {
        setBusy(true);
        const done = await answerOf(startScoringAction(starter));
        setBusy(false);
        if (done.error) return toastError("Not set up", done.error);
        router.refresh();
      }}
    >
      {SCORES_COPY.setUp}
    </Button>
  );
}

/** For a manager, never held: a version with no rules that clears the `scores` people have. */
export function TurnScoringOff({ scores }: { scores: number }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      loading={busy}
      leading={<Icon name="pause" />}
      onClick={async () => {
        if (!(await confirm({ title: `${SCORES_COPY.turnOff}?`, message: SCORES_COPY.turnOffConfirm(scores), confirmLabel: SCORES_COPY.turnOff, tone: "danger" }))) return;
        setBusy(true);
        const done = await answerOf(turnScoringOffAction());
        setBusy(false);
        if (done.error) return toastError("Not turned off", done.error);
        toast(done.notice ?? "Scoring is off.", { tone: "success" });
        router.refresh();
      }}
    >
      {SCORES_COPY.turnOff}
    </Button>
  );
}
