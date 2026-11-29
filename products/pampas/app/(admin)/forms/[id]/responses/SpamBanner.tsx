"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { reasonWords } from "./response-words";

/**
 * The notice on a suspected-spam response: why it was flagged, and the one
 * way out, accepting it, which sends the deliveries the flag held back
 * (spec §9), or rejecting it, which deletes it as the Delete button does
 * (restorable for 30 days). The region keeps its name; the e2e spec finds it by it.
 */
export function SpamBanner({
  reasons,
  accept,
  reject,
}: {
  reasons: string[];
  accept: () => Promise<{ error?: string }>;
  reject?: () => Promise<{ error?: string }>;
}) {
  const [pending, setPending] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const confirm = useConfirm();
  const router = useRouter();

  async function onAccept() {
    setPending(true);
    try {
      const result = await accept();
      if (!result?.error) {
        toast("Response accepted", { tone: "success", description: "Its held deliveries are going out now." });
        router.refresh();
      } else if (result.error === "not_flagged") {
        // double-click or a concurrent accept: the flag is already gone
        toast("Already accepted");
        router.refresh();
      } else {
        toastError("Could not accept the response", result.error);
      }
    } catch (err) {
      if (isRedirect(err)) throw err;
      toastError("Could not accept the response", err);
    } finally {
      setPending(false);
    }
  }

  async function onReject() {
    if (!reject) return;
    const sure = await confirm({
      title: "Reject this response as spam?",
      message: "It is deleted and its held deliveries never go out. You can restore it from the Deleted tab for 30 days.",
      confirmLabel: "Reject as spam",
    });
    if (!sure) return;
    setRejecting(true);
    try {
      const result = await reject();
      if (result?.error) toastError("Could not reject the response", result.error);
      else {
        toast("Response rejected as spam. You can restore it for 30 days.", { tone: "success" });
        router.refresh();
      }
    } catch (err) {
      if (isRedirect(err)) throw err;
      toastError("Could not reject the response", err);
    } finally {
      setRejecting(false);
    }
  }

  return (
    <section aria-label="Suspected spam">
      <Alert
        tone="warning"
        role="note"
        live="off"
        icon={<Icon name="shield-alert" />}
        title="Suspected spam"
        action={
          <span className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" loading={pending} disabled={rejecting} onClick={onAccept}>
              Accept response
            </Button>
            {reject ? (
              <Button type="button" loading={rejecting} disabled={pending} onClick={onReject}>
                Reject as spam
              </Button>
            ) : null}
          </span>
        }
      >
        <p>Held back from this form&apos;s destinations. Flagged because:</p>
        <ul className="list-disc pl-5">
          {reasonWords(reasons).map((words) => (
            <li key={words}>{words}</li>
          ))}
        </ul>
      </Alert>
    </section>
  );
}
