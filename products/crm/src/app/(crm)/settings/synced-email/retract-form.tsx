"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "@brand/react/toast-store";
import { useActionState } from "@/components/toasts";
import type { ReactNode } from "react";
import { Button } from "@/components/ui";
import { guardSubmit, useConfirm } from "@brand/react/Dialog";
import { retractSyncedEmailsAction, type RetractState } from "./actions";

/**
 * The table, wrapped in the form that retracts the ticked rows.
 *
 * The button says how many rows it deletes, and the confirm it opens (the
 * house dialog, never a `window.confirm`) says it again: this deletes timeline
 * entries other people are looking at, and the number is the check on a stray
 * "select all".
 *
 * **Why the bar is sticky and why the residue button exists.** Bastian reported
 * on 3 September that he had opened this page, pressed "Check against Gmail",
 * gone back to a lead, and found the drafts still on it. They were: the page
 * had done exactly what he asked and nothing more. Checking is a read. The
 * button that actually deletes sat at the bottom of a 185-row table, below
 * everything, and the audit log confirms it: `gmail_sync.retracted` has never
 * been written, by anyone, since the screen shipped.
 *
 * So the action follows the reader instead of waiting at the end of the
 * scroll, it says how many rows it is about to delete, and one press ticks
 * exactly the rows the rules already called residue — which is the whole job on
 * this screen, and was previously 26 individual clicks.
 *
 * Selection stays uncontrolled (the checkboxes are plain server-rendered inputs
 * inside the form, read by name on submit). This only counts them and, for the
 * residue button, sets them — there is no second copy of the selection to drift
 * from the one the form actually posts.
 */
export function RetractForm({
  children,
  residueCount,
}: {
  children: ReactNode;
  /** Rows Gmail no longer resolves that the keep-rules did not settle. 0 before a check. */
  residueCount: number;
}) {
  const [state, action, pending] = useActionState<RetractState, FormData>(
    retractSyncedEmailsAction,
    {},
  );
  const tt = useTranslations("common.toast");
  useEffect(() => {
    if (state.retracted !== undefined) toast(tt("retracted", { count: state.retracted }), { tone: "success" });
    // Each settled retraction is a new state object; the translator is configuration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
  const formRef = useRef<HTMLFormElement>(null);
  const [selected, setSelected] = useState(0);
  const confirm = useConfirm();

  const boxes = useCallback(
    (): HTMLInputElement[] =>
      Array.from(formRef.current?.querySelectorAll<HTMLInputElement>('input[name="ledgerId"]') ?? []),
    [],
  );
  const recount = useCallback(() => setSelected(boxes().filter((b) => b.checked).length), [boxes]);

  const selectResidue = () => {
    for (const box of boxes()) box.checked = box.dataset.residue === "1";
    recount();
  };
  const clearAll = () => {
    for (const box of boxes()) box.checked = false;
    recount();
  };

  return (
    <form ref={formRef} action={action} onChange={recount}>
      {children}
      {/* The house sticky action bar (see acquisition/campaigns/campaign-form).
          bottom-3 so it clears the viewport edge on a short list too. */}
      <div className="sticky bottom-3 z-10 m-3 flex flex-wrap items-center gap-3 rounded-xl border bg-card/95 p-3 shadow-xl backdrop-blur-xl">
        <span className="text-sm font-medium text-foreground" role="status" aria-live="polite">
          {selected === 0 ? "Nothing selected" : `${selected} selected`}
        </span>
        {residueCount > 0 ? (
          <Button type="button" variant="secondary" onClick={selectResidue}>
            Select the {residueCount} that look like residue
          </Button>
        ) : null}
        {selected > 0 ? (
          <Button type="button" variant="secondary" onClick={clearAll}>
            Clear
          </Button>
        ) : null}
        {state.error ? (
          <p role="alert" className="text-xs font-medium text-danger-600">
            {state.error}
          </p>
        ) : null}
        <div className="ml-auto">
          <Button
            type="submit"
            variant="danger"
            disabled={selected === 0}
            loading={pending}
            loadingLabel="Retracting…"
            onClick={guardSubmit(confirm, {
              title: `Retract ${selected} synced ${selected === 1 ? "email" : "emails"}?`,
              message: "They come off the contacts' timelines, and the sync will not write them back.",
              confirmLabel: "Retract",
            })}
          >
            {selected > 0 ? `Retract ${selected} selected` : "Retract selected"}
          </Button>
        </div>
      </div>
    </form>
  );
}
