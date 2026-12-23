"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import type { ActionState } from "@codefox/shared/http/action";
import { DateField } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field } from "@/components/ui";
import { updateDealAction } from "../actions";

/** Emptied, it renews no more. */
export function RenewsForm({ dealId, renewsOn }: { dealId: string; renewsOn: string }) {
  const t = useTranslations("deals.page.renews");
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<ActionState, FormData>(updateDealAction.bind(null, dealId), {});
  useCloseDialogOnSuccess(formRef, pending, state.error, t("saved"));
  return (
    <form ref={formRef} action={action} className="space-y-4">
      <Field label={t("label")}>
        <DateField name="renewsOn" defaultValue={renewsOn} autoFocus />
      </Field>
      <ModalFooter label={t("save")} error={state.error} />
    </form>
  );
}
