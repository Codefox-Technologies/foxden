"use client";

import { Button } from "@/packages/brand/react/controls";
import { SecretReveal as Reveal } from "@/packages/brand/react/copy";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/packages/brand/react/Dialog";

/**
 * Shown exactly once after a webhook create or rotate. The plaintext secret
 * exists client-side only in this dialog's props — it is never stored, and
 * closing the dialog is the last time anyone sees it.
 */
export function SecretReveal({ secret, onClose }: { secret: string; onClose: () => void }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogTitle>Webhook secret</DialogTitle>
        <DialogDescription className="mt-1">
          Put it where your receiver verifies signatures.
        </DialogDescription>
        <div className="mt-3">
          <Reveal secret={secret} />
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="primary">Done</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
