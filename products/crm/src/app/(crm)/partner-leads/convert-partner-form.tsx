"use client";

import { type ReactNode } from "react";
import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { DateField } from "@/components/fields";
import { FormSection, ModalFooter } from "@/components/modal";
import { convertPartnerLeadAction } from "./actions";
import { PaidByFields } from "../partners/[id]/edit-partner-form";
import type { ActionState } from "@codefox/shared/http/action";

export function ConvertPartnerForm({
  partnerLeadId,
  defaultName,
  defaultNature,
  defaultKind,
  kinds,
  editKinds,
  currencies,
}: {
  partnerLeadId: string;
  defaultName: string;
  defaultNature: string;
  /** The lead's kind, which the partner takes unless changed here. */
  defaultKind: string;
  /** The partner kinds on offer, in the list's order, the record's own kept even once archived. */
  kinds: readonly { value: string; label: string }[];
  /** An admin's "Edit list…" for them, outside the form: the editor has forms of its own. */
  editKinds?: ReactNode;
  /** The workspace's currencies, the default first: what a fixed amount can be paid in (K3). */
  currencies: string[];
}) {
  const t = useTranslations("partners");
  const tp = useTranslations("partners.detail");
  const tc = useTranslations("common");
  const [state, action, pending] = useActionState<ActionState, FormData>(
    convertPartnerLeadAction,
    {},
  );

  return (
    <>
    {editKinds ? <div className="mb-1 flex justify-end">{editKinds}</div> : null}
    <form action={action} className="space-y-6">
      <input type="hidden" name="partnerLeadId" value={partnerLeadId} />
      <FormSection title={tp("partnership")}>
        <Field label={t("form.name")}>
          <Input name="name" required defaultValue={defaultName} placeholder="Acme: reseller partnership" data-autofocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("form.kind")}>
            <Select name="kind" defaultValue={defaultKind}>
              {kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
            </Select>
          </Field>
          <PaidByFields
            kind="share"
            currencies={currencies}
            share={
              <Field label={t("form.commission")} hint={t("form.commissionHint")}>
                <Input name="commissionPct" inputMode="decimal" placeholder="e.g. 12.5" />
              </Field>
            }
          />
        </div>
        <Field label={t("form.nature")}>
          <Textarea
            name="partnershipNature"
            rows={3}
            defaultValue={defaultNature}
            placeholder="Describe the nature of the partnership"
          />
        </Field>
      </FormSection>
      <FormSection title={tp("agreementTitle")}>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="agreementSigned" value="on" />
          {t("form.agreementSigned")}
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("form.agreementSignedAt")}>
            <DateField name="agreementSignedAt" />
          </Field>
          <Field label={t("form.agreementUrl")}>
            <Input name="agreementUrl" inputMode="url" placeholder="https://…" />
          </Field>
        </div>
        <Field label={t("form.agreementNotes")}>
          <Textarea name="agreementNotes" rows={2} placeholder="Any notes about the agreement" />
        </Field>
      </FormSection>

      <ModalFooter label={t("form.convert")} pendingLabel={tc("creating")} pending={pending} error={state.error} />
    </form>
    </>
  );
}
