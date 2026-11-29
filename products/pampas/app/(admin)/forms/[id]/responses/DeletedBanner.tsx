"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

/**
 * The notice on a respondent-deleted response (§10): the purge date and the
 * one way out, restoring inside the 30-day grace window. Deliveries the
 * deletion cancelled are never re-sent.
 */
export function DeletedBanner({
  purgedOn,
  restore,
}: {
  /** The purge date, drawn by the caller (LocalTime, in the reader's zone). */
  purgedOn: ReactNode;
  restore: () => Promise<{ error?: string }>;
}) {
  const [pending, setPending] = useState(false);
  const router = useRouter();

  async function onRestore() {
    setPending(true);
    try {
      const result = await restore();
      if (!result?.error) {
        toast("Response restored", { tone: "success" });
        router.refresh();
      } else if (result.error === "not_restorable") {
        // double-click, a concurrent restore, or a tombstone past its grace window
        toast("This response can no longer be restored", { tone: "danger" });
        router.refresh();
      } else {
        toastError("Could not restore the response", result.error);
      }
    } catch (err) {
      if (isRedirect(err)) throw err;
      toastError("Could not restore the response", err);
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-label="Deleted response">
      <Alert
        tone="plain"
        role="note"
        live="off"
        icon={<Icon name="trash-2" />}
        title={<>Deleted, to be purged on {purgedOn}</>}
        action={
          <Button type="button" loading={pending} onClick={onRestore}>
            Restore
          </Button>
        }
      >
        Restoring brings the response back for everyone; deliveries already cancelled are not re-sent.
      </Alert>
    </section>
  );
}
