"use client";

import { Button } from "@/packages/brand/react/controls";
import { SecretReveal } from "@/packages/brand/react/copy";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { DESTINATION_COPY } from "@/lib/destinations/words";

/** Shown this once. */
export function SecretOnce({ name, secret, onClose }: { name: string; secret: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{`${name}'s signing secret`}</DialogTitle>
        <DialogDescription className="growth-dialog-desc">{DESTINATION_COPY.secretNote}</DialogDescription>
        <SecretReveal secret={secret} />
        <FormActions>
          <Button variant="primary" onClick={onClose}>
            I have copied it
          </Button>
        </FormActions>
      </DialogContent>
    </Dialog>
  );
}
