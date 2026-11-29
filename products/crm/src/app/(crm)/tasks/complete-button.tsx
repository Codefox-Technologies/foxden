"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { completeTaskAction, reopenTaskAction } from "@/app/(crm)/timeline-actions";
import { cx } from "@/components/ui";

export function CompleteTaskButton({
  taskId,
  completed = false,
}: {
  taskId: string;
  completed?: boolean;
}) {
  const t = useTranslations("tasks");
  const [pending, startTransition] = useTransition();
  const tt = useTranslations("common.toast");
  const fail = useToastError();
  const run = (done: boolean) =>
    startTransition(async () => {
      try {
        await (done ? completeTaskAction(taskId) : reopenTaskAction(taskId));
      } catch (error) {
        fail(done ? tt("taskDoneFailed") : tt("taskReopenFailed"), error);
        return;
      }
      // Done offers Undo, since reopening is the same button's other half.
      if (done) toast(tt("taskDone"), { tone: "success", action: { label: tt("undo"), onClick: () => run(false) } });
      else toast(tt("taskReopened"), { tone: "success" });
    });
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => run(!completed)}
      title={completed ? t("reopen") : t("markDone")}
      className={cx(
        // The drawn circle stays 20px; the pseudo-element gives a finger the
        // 36px it needs without changing how the row looks.
        "relative flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 fx-press",
        "after:absolute after:-inset-2 after:content-['']",
        completed
          ? "border-success-500 bg-success-500 text-white"
          : "border-input text-transparent hover:border-success-500 hover:text-success-500",
        pending && "opacity-40",
      )}
    >
      <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M2 6.5 4.5 9 10 3.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}
