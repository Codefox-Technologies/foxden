"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { setPartnerAttributionAction } from "@/app/(crm)/partners/actions";
import { Button, Select } from "@/components/ui";
import { ModalFooter, useInModal } from "@/components/modal";
import type { AttributableEntity } from "@/modules/partners/attribution";

/**
 * The picker's form, split out of `PartnerAttribution` so a refusal can be
 * shown.
 *
 * The action used to swallow every rejection on the reasoning that the picker
 * never offers a partner the write boundary will reject. Two things broke that:
 * the lead and deal pickers *did* offer such partners, and a refusal can now
 * depend on the deal's own state — a confirmed split, a recorded payout — which
 * no amount of filtering the options can predict. A Save that silently does
 * nothing is worse than either.
 *
 * The strings are passed in already translated: the parent is a server
 * component with the `next-intl` server API, and this one only has to render.
 */
export function AttributionForm({
  entity,
  entityId,
  currentId,
  options,
  noneLabel,
  saveLabel,
  closeDialogOnSuccess = false,
}: {
  entity: AttributableEntity;
  entityId: string;
  currentId: string;
  options: { id: string; name: string }[];
  noneLabel: string;
  saveLabel: string;
  /** Opt-in: close the dialog the form sits in once the change is saved (the lead and opportunity pages). */
  closeDialogOnSuccess?: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    setPartnerAttributionAction.bind(null, entity, entityId),
    {},
  );
  const formRef = useRef<HTMLFormElement>(null);
  const noForm = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(closeDialogOnSuccess ? formRef : noForm, pending, state.error, toastWords("attributionSaved"));

  // In a dialog (the record pages' Credit a partner) the save is the footer's;
  // inline (Settings) it stays the full-width button under the picker.
  const inModal = useInModal();
  return (
    <form ref={formRef} action={formAction} className={inModal ? "space-y-4" : "space-y-2"}>
      {state.error && !inModal ? (
        <p className="text-xs text-danger-600" role="alert">
          {state.error}
        </p>
      ) : null}
      <Select name="partnerId" defaultValue={currentId} aria-label={saveLabel} data-autofocus={inModal ? "" : undefined}>
        <option value="">{noneLabel}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
      {inModal ? (
        <ModalFooter label={saveLabel} error={state.error} />
      ) : (
        <Button type="submit" variant="secondary" className="w-full" disabled={pending}>
          {saveLabel}
        </Button>
      )}
    </form>
  );
}
