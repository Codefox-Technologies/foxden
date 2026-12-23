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
 * Queueing IS sending: there is no approval step behind it, so a person presses it. The refusals are
 * shown: `queueTemplateEmail` returns null for a contact with no address, an unsubscribed one, or a
 * missing template.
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
