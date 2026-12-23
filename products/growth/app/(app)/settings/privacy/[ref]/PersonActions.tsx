"use client";

import { useState, useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, useHeld } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { DatePicker } from "@/packages/brand/react/DateField";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { ERASE_COPY } from "@/lib/compliance/people/copy";

/** The stops are never held. Erase asks first, naming what goes and what stays, with the focus on Cancel. */
export function PersonActions({
  stops,
  stop,
  erase,
  goes,
  stays,
  today,
}: {
  stops: ReadonlyArray<{ key: string; label: string }>;
  stop: (keys: string[] | "all", received: string) => Promise<ActionState>;
  erase: (received: string) => Promise<ActionState>;
  goes: string;
  stays: readonly string[];
  today: string;
}) {
  const [received, setReceived] = useState("");
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const held = useHeld(pending);
  const said = (done: ActionState): void => {
    toast(done.error ?? done.notice ?? "Saved", { tone: done.error ? "danger" : "success" });
  };
  return (
    <div className="growth-stack">
      <DatePicker label={ERASE_COPY.received} hint={ERASE_COPY.receivedHint} value={received} onValueChange={setReceived} max={today} clearable />
      {stops.length ? (
        <div role="group" aria-label={ERASE_COPY.stopsTitle} className="growth-actions">
          {stops.map((s) => (
            <Button key={s.key} variant="secondary" {...held(s.key, () => start(async () => said(await answerOf(stop([s.key], received)))))}>
              {s.label}
            </Button>
          ))}
          {stops.length > 1 ? (
            <Button variant="secondary" {...held("all", () => start(async () => said(await answerOf(stop("all", received)))))}>
              {ERASE_COPY.stopEverything}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="growth-actions">
        <Button variant="danger" {...held("erase", () => setAsking(true))}>
          {ERASE_COPY.erase}
        </Button>
      </div>
      <ConfirmDialog
        open={asking}
        title={ERASE_COPY.confirmTitle}
        message={
          <span className="growth-stack-tight">
            <span>{ERASE_COPY.goes(goes)}</span>
            {stays.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </span>
        }
        confirmLabel={ERASE_COPY.erase}
        busy={pending}
        onCancel={() => setAsking(false)}
        onConfirm={() =>
          start(async () => {
            const done = await answerOf(erase(received));
            setAsking(false);
            if (done?.error) said(done);
          })
        }
      />
    </div>
  );
}
