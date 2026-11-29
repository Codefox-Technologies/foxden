"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input, Textarea } from "@brand/react/controls";
import type { ActionState } from "@codefox/shared/http/action";
import { ModalFooter } from "@/components/modal";
import { saveQuoteSellerAction } from "@/app/(crm)/quote-seller-actions";

/** What the quote's seller-details pencil edits: every quote's lines, and this brand's logo. */
export function SellerForm({ brandId, details, logoUrl, labels }: {
  brandId: string;
  details: string;
  logoUrl: string | null;
  labels: { details: string; detailsHint: string; logo: string; logoHint: string; save: string; saving: string };
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveQuoteSellerAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("sellerSaved"));
  return (
    <form ref={formRef} action={action} className="space-y-4">
      <input type="hidden" name="brandId" value={brandId} />
      <Field label={labels.details} hint={labels.detailsHint}>
        <Textarea name="details" rows={4} maxLength={500} defaultValue={details} autoFocus />
      </Field>
      <Field label={labels.logo} hint={labels.logoHint}>
        <Input name="logoUrl" type="url" inputMode="url" maxLength={2000} placeholder="https://" defaultValue={logoUrl ?? ""} />
      </Field>
      <ModalFooter label={labels.save} pendingLabel={labels.saving} error={state.error} />
    </form>
  );
}
