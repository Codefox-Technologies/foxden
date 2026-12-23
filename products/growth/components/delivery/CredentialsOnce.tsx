"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { SecretReveal } from "@/packages/brand/react/copy";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/packages/brand/react/Dialog";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { toast } from "@/packages/brand/react/Toaster";

/** The credentials are shown this once. */
export function CredentialsOnce({
  address,
  onClose,
}: {
  address: string;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>Postmark's webhook address</DialogTitle>
        <DialogDescription className="growth-dialog-desc">
          Paste it as the webhook's address in Postmark now: its password is
          shown this once. Make new credentials if it is lost; the old ones stop
          at once.
        </DialogDescription>
        <SecretReveal secret={address} />
        <FormActions>
          <Button variant="primary" onClick={onClose}>
            I have copied it
          </Button>
        </FormActions>
      </DialogContent>
    </Dialog>
  );
}

/** Made, then shown once. */
export function NewCredentials({
  action,
}: {
  action: () => Promise<ActionState<{ secret?: string }>>;
}) {
  const router = useRouter();
  const [secret, setSecret] = useState<string | null>(null);
  return (
    <>
      <ActionForm
        action={action}
        onSuccess={(state: ActionState<{ secret?: string }>) => {
          toast(state.notice ?? "New credentials made", { tone: "success" });
          if (state.secret) setSecret(state.secret);
          router.refresh();
        }}
        onError={(state) =>
          toast("New credentials", { tone: "danger", description: state.error })
        }
        renderMessage={() => null}
      >
        <SubmitButton
          className={buttonClass({ variant: "secondary", size: "sm" })}
          pendingLabel="Making…"
        >
          <Icon name="key-round" /> New credentials
        </SubmitButton>
      </ActionForm>
      {secret ? (
        <CredentialsOnce address={secret} onClose={() => setSecret(null)} />
      ) : null}
    </>
  );
}
