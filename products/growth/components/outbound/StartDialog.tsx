"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { RELEASE_WORDS } from "@/lib/outbound/words";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * The form carries the version print of what the card drew; a save in between makes it stale and the
 * start is refused.
 */
export function StartDialog({ kind, name, steps, fingerprint, action, disabled, why }: { kind: "start" | "publish"; name: string; steps: string[]; fingerprint: string; action: Run; disabled: boolean; why: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" size="sm" disabled={disabled} title={disabled && why ? why : undefined} onClick={() => setOpen(true)} leading={<Icon name={kind === "start" ? "play" : "send"} />}>
        {kind === "start" ? "Start" : "Publish changes"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md" closeLabel="Close">
          <ActionForm action={action} done={kind === "start" ? `${name} is started.` : "The change is published."} className="growth-stack">
            <DialogTitle>{kind === "start" ? `Start ${name}?` : `Publish the change to ${name}?`}</DialogTitle>
            <DialogDescription>{RELEASE_WORDS.says(kind)} Mail that goes cannot be called back.</DialogDescription>
            <ol className="growth-notes" aria-label="Its steps">
              {steps.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ol>
            <input type="hidden" name="fingerprint" value={fingerprint} />
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Not yet
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel={kind === "start" ? "Starting" : "Publishing"}>
                {kind === "start" ? "Start it" : "Publish it"}
              </SubmitButton>
            </DialogFooter>
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}
