"use client";

import { useState } from "react";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { RowActions } from "@/packages/brand/react/RowActions";
import { attempt } from "@/lib/attempt";
import { toast } from "@/packages/brand/react/Toaster";
import {
  deleteWebhookAction,
  rotateWebhookSecretAction,
  setWebhookEnabledAction,
} from "../actions";

/**
 * An endpoint's actions, behind its ⋯. Pause is recoverable; rotating and
 * deleting are not, so both ask first and name what goes, and delete is last
 * in red. A rotated secret is shown once, in a dialog of its own.
 */
export default function WebhookControls({
  id,
  url,
  enabled,
}: {
  id: string;
  url: string;
  enabled: boolean;
}) {
  const [secret, setSecret] = useState<string | null>(null);

  async function undoPause() {
    const res = await attempt("Could not resume the endpoint", () => setWebhookEnabledAction(id, true));
    if (!res.error) toast(`Resumed deliveries to ${url}`, { tone: "success" });
  }

  return (
    <>
      <RowActions
        label={`Actions for ${url}`}
        actions={[
          {
            label: enabled ? "Pause" : "Resume",
            run: async () => {
              const res = await setWebhookEnabledAction(id, !enabled);
              // Pausing is put back by resuming, so it asks nothing and offers Undo (G1).
              if (!res.error)
                toast(enabled ? `Paused deliveries to ${url}` : `Resumed deliveries to ${url}`, {
                  action: enabled ? { label: "Undo", onClick: () => void undoPause() } : undefined,
                });
              return res;
            },
          },
          {
            label: "Rotate secret",
            run: async () => {
              const res = await rotateWebhookSecretAction(id);
              if (res.secret) setSecret(res.secret);
              return res;
            },
            confirm: {
              title: `Rotate the signing secret for ${url}?`,
              message: "The current secret stops verifying at once; the receiver needs the new one before the next delivery.",
              confirmLabel: "Rotate secret",
            },
          },
          {
            label: "Delete",
            tone: "danger",
            run: () => deleteWebhookAction(id),
            done: `Deleted the endpoint ${url}`,
            confirm: {
              title: `Delete the endpoint ${url}?`,
              message: "Nothing more is sent to it, and its delivery history is deleted with it. This can't be undone.",
              confirmLabel: "Delete endpoint",
            },
          },
        ]}
      />
      <Dialog open={secret !== null} onClose={() => setSecret(null)}>
        <DialogContent size="lg" closeLabel="Close">
          <DialogTitle>New signing secret</DialogTitle>
          <DialogDescription>
            For {url}. Copy it now: it is shown once and cannot be recovered.
          </DialogDescription>
          {secret && <CodeBlock label="Signing secret" code={secret} wrap />}
          <DialogFooter>
            <button type="button" className="fx-btn fx-btn-primary" onClick={() => setSecret(null)}>
              Done
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
