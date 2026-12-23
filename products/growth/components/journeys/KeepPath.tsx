"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { toastError } from "@/packages/brand/react/Toaster";

/**
 * It only drafts (the split goes, the kept path's steps take its place, the other path's steps go); a
 * person publishes it in the editor.
 */
export function KeepPath({ path, label, other, keep, disabled, why }: { path: "a" | "b"; label: string; other: string; keep: (path: "a" | "b") => Promise<ActionState>; disabled?: boolean; why?: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" leading={<Icon name="check" />} disabled={disabled} title={why} onClick={() => setOpen(true)}>
        Keep {label}
      </Button>
      <ConfirmDialog
        open={open}
        tone="primary"
        title={`Keep ${label}?`}
        message={`This drafts a change: the split goes, ${label}'s steps take its place, and ${other}'s steps are removed. Nothing changes for anyone until a person publishes it. People already at ${other}'s steps finish as they started.`}
        confirmLabel="Draft the change"
        cancelLabel="Not now"
        busy={busy}
        busyLabel="Drafting the change"
        onCancel={() => setOpen(false)}
        onConfirm={async () => {
          setBusy(true);
          try {
            const done = await answerOf(keep(path));
            if (done?.error) toastError("The change was not drafted", done.error);
          } finally {
            setBusy(false);
            setOpen(false);
          }
        }}
      />
    </>
  );
}
