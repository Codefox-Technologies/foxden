"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { Send } from "lucide-react";
import { useState, useTransition } from "react";
import { sendRebookEmailAction } from "@/app/(crm)/task-actions";
import { cx } from "@/components/ui";
import { buttonClass } from "@brand/react/controls";

/**
 * The prepared message, one click, sent by a person.
 *
 * Fennec has no Gmail draft-creation path, and the one time unsent drafts and
 * Fennec met it took a guard and a retraction script to clean up — so
 * this is a Fennec template through the normal outbox, not a draft in somebody's
 * mailbox. Queueing IS sending; there is no approval step behind it, which is
 * exactly why it is a button a human presses rather than something the sweep
 * does for them.
 *
 * The action's refusals are shown rather than swallowed: `queueTemplateEmail`
 * returns null for a contact with no address, an unsubscribed one, or a missing
 * template, and a button that reports success in any of those cases is worse
 * than one that does nothing.
 */
export function SendRebookButton({ taskId, label, button = false }: { taskId: string; label: string; button?: boolean }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const tt = useTranslations("common.toast");
  const fail = useToastError();
  const send = () =>
    startTransition(async () => {
      try {
        const sent = await sendRebookEmailAction(taskId);
        if (sent.ok) toast(sent.message, { tone: "success" });
        else fail(tt("rebookFailed"), new Error(sent.message));
        setResult(sent);
      } catch (error) {
        fail(tt("rebookFailed"), error);
      }
    });

  if (result?.ok) {
    return <span className="text-[11px] font-medium text-success-600">{result.message}</span>;
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        disabled={pending}
        onClick={send}
        className={
          // A full button in the task page's header; the small chip in a list row.
          button
            ? buttonClass()
            : cx(
                "inline-flex items-center gap-1 rounded-md border border-input px-1.5 py-0.5",
                "fx-press text-[10px] font-semibold text-foreground uppercase",
                "hover:border-accent-500 hover:text-accent-700 disabled:opacity-40",
              )
        }
      >
        <Send className={button ? "size-4" : "size-3"} />
        {label}
      </button>
    </span>
  );
}
