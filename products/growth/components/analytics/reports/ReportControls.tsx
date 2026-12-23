"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";

function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (act: () => Promise<ActionState>) =>
    start(async () => {
      const done = await answerOf(act());
      if (done.error) toast(done.error, { tone: "danger" });
      else {
        toast(done.notice ?? "Done", { tone: "success" });
        router.refresh();
      }
    });
  return { pending, run };
}

/** Each its own button, so the page head folds them behind More on a phone. None of them is ever held. */
export function ReportPreviewButton({ preview }: { preview: () => Promise<ActionState> }) {
  const { pending, run } = useAct();
  return (
    <Button variant="secondary" loading={pending} onClick={() => run(preview)}>
      Send me a preview
    </Button>
  );
}

export function ReportPauseButton({ pause, resume }: { pause: (() => Promise<ActionState>) | null; resume: (() => Promise<ActionState>) | null }) {
  const { pending, run } = useAct();
  const act = pause ?? resume;
  if (!act) return null;
  return (
    <Button variant="secondary" loading={pending} onClick={() => run(act)}>
      {pause ? "Pause" : "Resume"}
    </Button>
  );
}

export function ReportArchiveButton({ name, archive }: { name: string; archive: () => Promise<ActionState> }) {
  const confirm = useConfirm();
  const { pending, run } = useAct();
  return (
    <Button
      variant="secondary"
      loading={pending}
      onClick={async () => {
        if (await confirm({ title: `Archive ${name}?`, message: "It sends no more. Its sends stay on its page.", confirmLabel: "Archive" })) run(archive);
      }}
    >
      Archive
    </Button>
  );
}

/** Never held. */
export function RecipientRemove({ name, run: act }: { name: string; run: () => Promise<ActionState> }) {
  const router = useRouter();
  return (
    <RowActions
      label={`Actions for ${name}`}
      actions={[
        {
          label: "Remove",
          tone: "danger",
          confirm: { title: `Stop sending it to ${name}?`, message: "They get no more of these mails.", confirmLabel: "Remove" },
          run: async () => {
            const done = await answerOf(act());
            if (!done.error) {
              toast(done.notice ?? "Done", { tone: "success" });
              router.refresh();
            }
            return done;
          },
        },
      ]}
    />
  );
}
