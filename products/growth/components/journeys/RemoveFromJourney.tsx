"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast, toastError } from "@/packages/brand/react/Toaster";

export function RemoveFromJourney({ journeyId, journey, contactIds, remove }: { journeyId: string; journey: string; contactIds: string[]; remove: (id: string, contactIds: string[]) => Promise<ActionState> }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      loading={busy}
      onClick={async () => {
        const ok = await confirm({ title: `Take them out of ${journey}?`, message: "They leave it where they stand and get none of its emails still to come. What went already cannot be called back.", confirmLabel: "Take them out", cancelLabel: "Keep them in", tone: "danger" });
        if (!ok) return;
        setBusy(true);
        try {
          const done = await answerOf(remove(journeyId, contactIds));
          if (done?.error) return toastError("That did not work", done.error);
          if (done?.notice) toast(done.notice, { tone: "success" });
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      Remove from {journey}
    </Button>
  );
}
