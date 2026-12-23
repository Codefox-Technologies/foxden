"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";

/** An archived goal leaves every list and figure, and is kept for 25 months. */
export function ArchiveGoal({ name, run }: { name: string; run: () => Promise<ActionState> }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      loading={pending}
      onClick={async () => {
        if (!(await confirm({ title: `Archive ${name}?`, message: "It leaves every list and figure. Its history is kept for 25 months.", confirmLabel: "Archive" }))) return;
        start(async () => {
          const done = await answerOf(run());
          if (done.error) toast(done.error, { tone: "danger" });
          else {
            toast(done.notice ?? "Archived", { tone: "success" });
            router.refresh();
          }
        });
      }}
    >
      Archive
    </Button>
  );
}
