"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { revertSessionAction } from "@/app/(app)/ai-sessions/[id]/actions";
import { sessionHref } from "@/lib/ai-sessions/words";
import { newKey } from "@/components/new-key";

/** What the confirm says before a session is reverted: everything it does, and that nothing is lost. */
export const REVERT_CONFIRM = {
  title: "Revert this AI session?",
  message:
    "Every page it wrote that you can edit goes back to how it was before it, and a page it made goes to the trash. Where someone has changed a page since, their changes stay; where they changed the same place, the page is left as it is and listed for you. Every version stays in the history.",
  confirmLabel: "Revert",
  tone: "danger" as const,
};

/**
 * The revert itself, once confirmed: run to the end with one key (each call carries on where the last stopped),
 * then the session's page, which lists what was done to each page and what was left for a person.
 */
export function useRevertSession(sessionId: string) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const revert = () => {
    const key = newKey();
    start(async () => {
      try {
        for (let calls = 0; calls < 1000; calls++) {
          const result = await revertSessionAction(sessionId, key);
          if (result.error) return void toastError("The session was not reverted", new Error(result.error));
          if (result.carryOn) continue;
          toast(result.notice ?? "Reverted.", { tone: result.left || result.retry ? "info" : "success" });
          router.push(sessionHref(sessionId));
          router.refresh();
          return;
        }
      } catch (error) {
        toastError("The session was not reverted", error);
      }
    });
  };
  return { revert, pending };
}

/**
 * "Revert this session" (design §6.4), on the session's own page (a history row has it in its row menu):
 * confirmed first, then `useRevertSession`.
 */
export function RevertSession({ sessionId, label = "Revert this session", primary = false, describedBy }: { sessionId: string; label?: string; primary?: boolean; describedBy?: string }) {
  const confirm = useConfirm();
  const { revert, pending } = useRevertSession(sessionId);
  return (
    <button
      type="button"
      className={`fx-btn fx-btn-sm ${primary ? "fx-btn-danger" : "fx-btn-ghost"}`}
      disabled={pending}
      aria-describedby={describedBy}
      onClick={async () => {
        if (await confirm(REVERT_CONFIRM)) revert();
      }}
    >
      {pending ? "Reverting…" : label}
    </button>
  );
}
