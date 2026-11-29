"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/packages/brand/react/controls";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

/**
 * The operator's delete, for an erasure request that arrives by email: the
 * same 30-day tombstone the rights page, the API and MCP already write, so
 * Restore on the Deleted tab undoes it until the purge, and so does the
 * toast's Undo, which is the same restore.
 */
export function DeleteResponseButton({
  remove,
  restore,
}: {
  remove: () => Promise<{ error?: string }>;
  restore: () => Promise<{ error?: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function onConfirm() {
    setBusy(true);
    try {
      const result = await remove();
      if (result.error) {
        toastError("Could not delete the response", result.error);
        return;
      }
      setOpen(false);
      toast("Response deleted", {
        description: "It can be restored from the Deleted tab for 30 days.",
        action: { label: "Undo", onClick: () => void undo() },
      });
      router.refresh();
    } catch (err) {
      if (isRedirect(err)) throw err;
      toastError("Could not delete the response", err);
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    try {
      const result = await restore();
      if (result.error) toastError("Could not restore the response", result.error);
      else toast("Response restored", { tone: "success" });
    } catch (err) {
      if (isRedirect(err)) throw err;
      toastError("Could not restore the response", err);
    }
    router.refresh();
  }

  return (
    <>
      <Button type="button" variant="secondary" leading={<Icon name="trash-2" />} onClick={() => setOpen(true)}>
        Delete response
      </Button>
      <ConfirmDialog
        open={open}
        title="Delete this response?"
        message="It leaves Responses, Summary and exports at once, and deliveries not yet sent are cancelled. It can be restored from the Deleted tab for 30 days, then it is purged."
        confirmLabel="Delete response"
        busy={busy}
        busyLabel="Deleting…"
        onConfirm={onConfirm}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}
