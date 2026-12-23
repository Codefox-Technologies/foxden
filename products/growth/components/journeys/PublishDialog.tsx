"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { LANGUAGES_COPY } from "@/lib/languages/words";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * The form carries the fingerprint and the number the page was drawn with, so the rule refuses if
 * anything changed since.
 */
export function PublishDialog({
  kind,
  name,
  action,
  fingerprint,
  entrants,
  positions,
  changes,
  effects = [],
  languages = [],
  summary,
  disabled,
  why,
  size = "default",
}: {
  /** Each email step whose ready translations go live with it, one line each. */
  languages?: readonly string[];
  kind: "start" | "publish";
  name: string;
  action: Run;
  fingerprint: string;
  entrants: number | null;
  positions: { move: number; stay: number } | null;
  changes: readonly string[];
  /** What it does beyond sending email, read before the click. */
  effects?: readonly string[];
  summary: string;
  disabled: boolean;
  /** Said beside the button while it cannot be pressed. */
  why?: string | null;
  size?: "default" | "sm";
}) {
  const [open, setOpen] = useState(false);
  const [move, setMove] = useState("true");
  const inIt = positions ? positions.move + positions.stay : 0;
  return (
    <>
      <Button variant={disabled ? "secondary" : "primary"} size={size} disabled={disabled} title={disabled && why ? why : undefined} onClick={() => setOpen(true)} leading={<Icon name={kind === "start" ? "play" : "send"} />}>
        {kind === "start" ? "Start journey" : "Publish changes"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md" closeLabel="Close">
          <ActionForm action={action} done={kind === "start" ? `${name} is started.` : "The change is published."} className="growth-stack">
            <DialogTitle>{kind === "start" ? `Start ${name}?` : `Publish the change to ${name}?`}</DialogTitle>
            <DialogDescription>{summary} Mail that goes cannot be called back.</DialogDescription>
            {changes.length ? (
              <ul className="growth-notes">
                {changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            ) : null}
            {effects.length ? (
              <div className="growth-stack-tight">
                <strong>Beyond email</strong>
                <ul className="growth-notes">
                  {effects.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {languages.length ? (
              <div className="growth-stack-tight">
                <strong>{LANGUAGES_COPY.journeyLanguagesTitle}</strong>
                <ul className="growth-notes">
                  {languages.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <input type="hidden" name="fingerprint" value={fingerprint} />
            {entrants !== null ? <input type="hidden" name="entrants" value={entrants} /> : null}
            {kind === "publish" && inIt > 0 ? (
              <>
                <input type="hidden" name="move" value={move} />
                <RadioCards
                  legend="The people in it now"
                  value={move}
                  onValueChange={(v) => setMove(v === "false" ? "false" : "true")}
                  options={[
                    { value: "true", label: "Move people to the new path where they can", description: `${positions!.move} can move where they stand; ${positions!.stay} are at a step it removes, or would miss an email they are due, and finish on the path they started. Nobody gets an email twice.` },
                    { value: "false", label: "Keep everyone on the version they started", description: "The change reaches only people who enter from now on." },
                  ]}
                />
              </>
            ) : null}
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
