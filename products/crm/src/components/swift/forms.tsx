"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { ActionState } from "@codefox/shared/http/action";
import { addToSequenceAction, stopOutreachAction, stopRecordOutreachAction } from "@/app/(crm)/contacts/swift-actions";
import { ActionForm } from "@/components/action-form";
import { ModalFooter } from "@/components/modal";
import { Field, Select, Textarea } from "@/components/ui";
import { formValues } from "@/lib/form-values";
import { madeInApp } from "@brand/react/made-in-app";

/** A refusal keeps what was typed. */
export function AddToSequenceForm({ contactId, pressKey, sequences }: { contactId: string; pressKey: string; sequences: Array<{ id: string; name: string }> }) {
  const t = useTranslations("swift");
  const [v, setV] = useState<Record<string, string>>({});
  const save = async (prev: ActionState, form: FormData) => {
    const result = await addToSequenceAction(prev, form);
    setV(result.error ? formValues(form) : {});
    if (!result.notice) return result;
    madeInApp({ app: "growth", says: result.notice, name: sequences.find((s) => s.id === form.get("sequenceId"))?.name });
    return { ok: true };
  };
  return (
    <ActionForm action={save} saved={false} messageAt="end" closeDialogOnSuccess className="grid grid-cols-1 gap-3">
      <input type="hidden" name="contactId" value={contactId} />
      <input type="hidden" name="key" value={pressKey} />
      <Field label={t("sequence")}>
        <Select name="sequenceId" required defaultValue={v.sequenceId ?? ""} data-autofocus>
          <option value="">{t("pickSequence")}</option>
          {sequences.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("reason")} hint={t("reasonHint")}>
        <Textarea name="reason" rows={2} maxLength={500} defaultValue={v.reason ?? ""} />
      </Field>
      <ModalFooter label={t("addButton")} pendingLabel={t("adding")} />
    </ActionForm>
  );
}

export function StopOutreachForm({ contactId }: { contactId: string }) {
  const t = useTranslations("swift");
  return (
    <ActionForm action={stopOutreachAction} messageAt="end" closeDialogOnSuccess>
      <input type="hidden" name="contactId" value={contactId} />
      <ModalFooter label={t("stop")} pendingLabel={t("stopping")} tone="danger" />
    </ActionForm>
  );
}

export function StopRecordOutreachForm({ subject }: { subject: { dealId: string } | { companyId: string } }) {
  const t = useTranslations("swift");
  return (
    <ActionForm action={stopRecordOutreachAction} messageAt="end" closeDialogOnSuccess>
      {"dealId" in subject ? <input type="hidden" name="dealId" value={subject.dealId} /> : <input type="hidden" name="companyId" value={subject.companyId} />}
      <ModalFooter label={t("stop")} pendingLabel={t("stopping")} tone="danger" />
    </ActionForm>
  );
}
