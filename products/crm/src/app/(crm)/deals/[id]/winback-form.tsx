"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { updateWinbackAction } from "../actions";
import type { ActionState } from "@codefox/shared/http/action";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { DateField } from "@/components/fields";
import { ModalFooter } from "@/components/modal";

export function WinbackForm({
  dealId,
  defaults,
  winBack = true,
  focusDate = false,
}: {
  dealId: string;
  /** False when the winBack module is off: only the core Lost reason is
   *  offered, since the six fields below it are that module's and its hub
   *  route is 404 on this instance. */
  winBack?: boolean;
  /** Opened from "Set a win-back date": the date takes the focus, not the reason. */
  focusDate?: boolean;
  defaults: {
    lostReason: string;
    detailedExplanation: string;
    objections: string;
    competitor: string;
    previousProposal: string;
    whatWouldChange: string;
    suggestedWinbackDate: string;
  };
}) {
  const t = useTranslations("deals.winback");
  const bound = updateWinbackAction.bind(null, dealId);
  const [state, action, pending] = useActionState<ActionState, FormData>(bound, {});
  // It opens in a dialog from the Win-back card; saved, it closes.
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("lostSaved"));

  const inputCls = "fx-input";
  const areaCls = "fx-textarea";
  const labelCls = "mb-1 block text-xs font-medium text-muted-foreground";

  return (
    <form ref={formRef} action={action} className="space-y-3">
      <label className="block">
        <span className={labelCls}>{t("card.lostReason")}</span>
        <input name="lostReason" defaultValue={defaults.lostReason} className={inputCls} data-autofocus={focusDate ? undefined : true} />
      </label>
      {winBack ? (
        <>
        <label className="block">
          <span className={labelCls}>{t("card.detailedExplanation")}</span>
          <textarea
            name="detailedExplanation"
            defaultValue={defaults.detailedExplanation}
            className={areaCls}
          />
        </label>
        <label className="block">
          <span className={labelCls}>{t("card.objections")}</span>
          <textarea name="objections" defaultValue={defaults.objections} className={areaCls} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className={labelCls}>{t("card.competitor")}</span>
            <input name="competitor" defaultValue={defaults.competitor} className={inputCls} />
          </label>
          <label className="block">
            <span className={labelCls}>{t("card.suggestedWinbackDate")}</span>
            <DateField name="suggestedWinbackDate" defaultValue={defaults.suggestedWinbackDate} autoFocus={focusDate} />
          </label>
        </div>
        <label className="block">
          <span className={labelCls}>{t("card.previousProposal")}</span>
          <textarea
            name="previousProposal"
            defaultValue={defaults.previousProposal}
            className={areaCls}
          />
        </label>
        <label className="block">
          <span className={labelCls}>{t("card.whatWouldChange")}</span>
          <textarea
            name="whatWouldChange"
            defaultValue={defaults.whatWouldChange}
            className={areaCls}
          />
        </label>
        </>
      ) : null}
      <ModalFooter label={t("card.save")} error={state.error} />
    </form>
  );
}
