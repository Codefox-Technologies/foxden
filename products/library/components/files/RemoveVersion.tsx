"use client";

import { useState } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { buttonClass, Textarea } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/toast-store";
import { removeVersionAction, type VersionRemovedState } from "@/app/(app)/p/[id]/remove-version/actions";

/** The action checks again that the person may. */
export function RemoveVersion({ pageId, version, days }: { pageId: string; version: number; days: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => setOpen(true)} aria-label={`Remove version ${version}`}>
        Remove
      </button>
      {open && (
        <Dialog open onOpenChange={(o) => !o && setOpen(false)}>
          <DialogContent closeLabel="Close">
            <DialogTitle>Remove version {version}?</DialogTitle>
            <ActionForm<VersionRemovedState>
              action={removeVersionAction}
              onError={toastRefusal("Could not remove it.")}
              className="lib-stack"
              onSuccess={(state) => {
                setOpen(false);
                if (state.notice) toast(state.notice, { tone: "success", ...(state.also ? { description: state.also, keep: true } : {}) });
              }}
            >
              <input type="hidden" name="pageId" value={pageId} />
              <input type="hidden" name="version" value={version} />
              <p>
                This cannot be undone. Nobody can open this version again, search no longer finds it, and links and room items that show it stop working. The other versions stay as they are, and
                the history keeps its number.
              </p>
              <p>
                The file itself is deleted after {days} days, unless another page or version holds the same one. Copies already downloaded are not reached, nor are backups until they expire.
              </p>
              <label className="fx-field">
                <span className="fx-label">Why it is removed</span>
                <Textarea name="reason" required maxLength={500} rows={3} placeholder="It named a client who asked to be taken out." />
              </label>
              <p className="fx-hint">The reason is kept in the audit.</p>
              <DialogFooter>
                <button type="submit" className={buttonClass({ variant: "danger" })}>Remove version {version}</button>
              </DialogFooter>
            </ActionForm>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
