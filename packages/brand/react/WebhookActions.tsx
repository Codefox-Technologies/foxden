"use client";

import { useState } from "react";
import { buttonClass } from "./controls";
import { SecretReveal } from "./copy";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./Dialog";
import { RowActions } from "./RowActions";
import { isRedirect, toast, toastError } from "./toast-store";

const failed = (answer: unknown): answer is { error: string } =>
  !!answer && typeof answer === "object" && typeof (answer as { error?: unknown }).error === "string" && !!(answer as { error: string }).error;

export interface WebhookActionsProps {
  /** The endpoint's id, handed to each action. */
  id: string;
  /** The endpoint as the row names it (its address), in the menu's name, the questions and the toasts. */
  name: string;
  /** Whether deliveries go to it now: the menu offers Pause while it is enabled, Resume while it is paused. */
  enabled: boolean;
  /** Pauses or resumes the endpoint: a server action taking the id and the state wanted. */
  setEnabled: (id: string, enabled: boolean) => Promise<unknown>;
  /** Makes a new signing secret, answered once as `{ secret }`. */
  rotate: (id: string) => Promise<unknown>;
  /** Deletes the endpoint and its delivery history. */
  remove: (id: string) => Promise<unknown>;
}

/**
 * An endpoint's actions, behind its row's menu. Pause is put back by resuming, so it asks nothing and offers Undo;
 * rotating and deleting are not, so both ask first and name what goes, and delete is last in red. A rotated secret is
 * shown once, in a dialog of its own.
 */
export function WebhookActions({ id, name, enabled, setEnabled, rotate, remove }: WebhookActionsProps) {
  const [secret, setSecret] = useState<string | null>(null);

  async function undoPause() {
    try {
      const answer = await setEnabled(id, true);
      if (failed(answer)) toastError("Could not resume the endpoint", answer.error);
      else toast(`Resumed deliveries to ${name}`, { tone: "success" });
    } catch (error) {
      if (isRedirect(error)) throw error;
      toastError("Could not resume the endpoint", error);
    }
  }

  return (
    <>
      <RowActions
        label={`Actions for ${name}`}
        actions={[
          {
            label: enabled ? "Pause" : "Resume",
            run: async () => {
              const answer = await setEnabled(id, !enabled);
              if (!failed(answer))
                toast(enabled ? `Paused deliveries to ${name}` : `Resumed deliveries to ${name}`, {
                  action: enabled ? { label: "Undo", onClick: () => void undoPause() } : undefined,
                });
              return answer;
            },
          },
          {
            label: "Rotate secret",
            run: async () => {
              const answer = await rotate(id);
              const made = answer && typeof answer === "object" ? (answer as { secret?: unknown }).secret : undefined;
              if (typeof made === "string" && made) setSecret(made);
              return answer;
            },
            confirm: {
              title: `Rotate the signing secret for ${name}?`,
              message: "The current secret stops verifying at once; the receiver needs the new one before the next delivery.",
              confirmLabel: "Rotate secret",
            },
          },
          {
            label: "Delete",
            tone: "danger",
            run: () => remove(id),
            done: `Deleted the endpoint ${name}`,
            confirm: {
              title: `Delete the endpoint ${name}?`,
              message: "Nothing more is sent to it, and its delivery history is deleted with it. This can't be undone.",
              confirmLabel: "Delete endpoint",
            },
          },
        ]}
      />
      <Dialog open={secret !== null} onClose={() => setSecret(null)}>
        <DialogContent size="lg" closeLabel="Close">
          <DialogTitle>New signing secret</DialogTitle>
          <DialogDescription>For {name}.</DialogDescription>
          {secret ? <SecretReveal secret={secret} /> : null}
          <DialogFooter>
            <button type="button" className={buttonClass({ variant: "primary" })} onClick={() => setSecret(null)}>
              Done
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
