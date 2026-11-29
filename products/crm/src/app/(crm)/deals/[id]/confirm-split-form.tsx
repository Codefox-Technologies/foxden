"use client";

import { useRef } from "react";
import { confirmPartnerPercentageAction } from "../actions";
import type { ActionState } from "@codefox/shared/http/action";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { ModalFooter } from "@/components/modal";

/**
 * Set + confirm the partner's percentage on a deal. Prefilled with the page's
 * suggestion (`defaultPartnerPct`: the equal pool split, or the partner's
 * standing rate where there is no pool), or the current value once confirmed —
 * never written without this explicit action (PRD §8). `max` is the instance's
 * ceiling, resolved by the page from the same setting the service checks.
 * Rejections surface inline via useActionState.
 */
export function ConfirmSplitForm({
  dealId,
  suggested,
  max,
  confirmed,
  hasPayouts = false,
  standingHint = null,
}: {
  dealId: string;
  suggested: string;
  max: number;
  confirmed: boolean;
  hasPayouts?: boolean;
  standingHint?: string | null;
}) {
  const bound = confirmPartnerPercentageAction.bind(null, dealId);
  const [state, action, pending] = useActionState<ActionState, FormData>(bound, {});
  // It opens in a dialog from the Partner card; saved, it closes.
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("splitConfirmed"));
  return (
    <form ref={formRef} action={action} className="space-y-3">
      <div className="fx-field">
        <label className="fx-label" htmlFor={`${dealId}-pct`}>
          Partner share
        </label>
        <div className="fx-input flex items-center gap-2 pr-3" data-money-field="">
          <input
            id={`${dealId}-pct`}
            name="partnerPct"
            defaultValue={suggested}
            inputMode="decimal"
            placeholder="e.g. 5"
            aria-describedby={`${dealId}-pct-hint`}
            className="min-w-0 flex-1 bg-transparent outline-none"
            data-autofocus
          />
          <span className="text-sm font-semibold text-muted-foreground">%</span>
        </div>
        <p id={`${dealId}-pct-hint`} className="fx-hint">
          Between 0 and {max}%.
        </p>
      </div>
      {!confirmed && standingHint ? (
        <p className="text-xs text-muted-foreground">
          Suggested {suggested}% (equal pool split). Partner’s standing rate: {standingHint}%.
        </p>
      ) : null}
      {confirmed && hasPayouts ? (
        <label className="flex items-start gap-2 text-xs text-muted-foreground">
          <input type="checkbox" name="extraConfirm" value="1" className="mt-0.5" />
          <span>Change the agreed percentage even though this deal has payouts.</span>
        </label>
      ) : null}
      <ModalFooter label={confirmed ? "Update percentage" : "Confirm percentage"} error={state.error} />
    </form>
  );
}
