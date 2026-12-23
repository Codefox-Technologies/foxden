"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { setPartnerAttributionAction } from "@/app/(crm)/partners/actions";
import { Button, Select } from "@/components/ui";
import { ModalFooter, useInModal } from "@/components/modal";
import type { AttributableEntity } from "@/modules/partners/attribution";

/**
 * Shows the action's refusal: it can depend on the deal's own state (a confirmed split, a recorded
 * payout), which filtering the options cannot predict. The strings arrive translated from the server
 * parent.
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
