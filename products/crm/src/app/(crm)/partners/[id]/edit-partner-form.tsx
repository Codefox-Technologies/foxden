"use client";

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import type { ActionState } from "@codefox/shared/http/action";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { DateField, MoneyField } from "@/components/fields";
import { FormSection, ModalFooter } from "@/components/modal";
import type { Partner } from "@/modules/partners/service";
import { patchContactFieldAction } from "../../contacts/actions";
import { updatePartnerAction } from "../actions";
import { RegionField } from "@/components/region-field";

const STATUSES: Partner["status"][] = ["active", "pending", "ended"];
/** The partner's person, edited here and saved on their contact record. */
const CONTACT_FIELDS = ["jobTitle", "email", "phone", "linkedinUrl"] as const;
type ContactField = (typeof CONTACT_FIELDS)[number];

/**
 * The partner page's one Edit dialog: the partnership's terms, its agreement,
 * the payment profile and notes (one save through `updatePartnerAction`, as
 * the terms form posted), then the person's job title and channels, each
 * changed one saved on their contact as the page's inline fields did.
 */
export function EditPartnerForm({
  partnerId,
  contactId,
  partner,
  contact,
  kinds,
  editKinds,
  currencies,
}: {
  partnerId: string;
  contactId: string;
  partner: Pick<
    Partner,
    | "name"
    | "status"
    | "kind"
    | "commissionPct"
    | "commissionKind"
    | "commissionFixedCentimes"
    | "commissionFixedCurrency"
    | "location"
    | "startDate"
    | "partnershipNature"
    | "agreementSigned"
    | "agreementSignedAt"
    | "agreementUrl"
    | "agreementNotes"
    | "paymentReference"
    | "paymentNotes"
    | "notes"
  >;
  contact: Record<ContactField, string>;
  /** The partner kinds on offer, in the list's order, the record's own kept even once archived. */
  kinds: readonly { value: string; label: string }[];
  /** An admin's "Edit list…" for them, outside the form: the editor has forms of its own. */
  editKinds?: ReactNode;
  /** The workspace's currencies, the default first: what a fixed amount can be paid in (PART-12). */
  currencies: string[];
}) {
  const t = useTranslations("partners");
  const tcon = useTranslations("contacts.new");
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<ActionState, FormData>(async (prev, formData) => {
    const saved = await updatePartnerAction(partnerId, prev, formData);
    if (saved.error) return saved;
    for (const field of CONTACT_FIELDS) {
      const value = String(formData.get(field) ?? "").trim();
      if (value === contact[field]) continue;
      const patched = await patchContactFieldAction(contactId, field, value);
      if (patched.error) return { error: patched.error };
    }
    router.refresh();
    return {};
  }, {});
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("detailsSaved"));

  return (
    <>
    {editKinds ? <div className="mb-1 flex justify-end">{editKinds}</div> : null}
    <form ref={formRef} action={action} className="space-y-6">
      <FormSection title={t("detail.partnership")}>
        <Field label={t("form.name")}>
          <Input name="name" required maxLength={200} defaultValue={partner.name} data-autofocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("detail.status")}>
            <Select name="status" defaultValue={partner.status}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`tabs.${s}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("form.kind")} hint={t("form.kindHint")}>
            <Select name="kind" defaultValue={partner.kind}>
              {kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
            </Select>
          </Field>
          <PaidByFields
            kind={partner.commissionKind}
            currencies={currencies}
            fixedCentimes={partner.commissionFixedCentimes}
            fixedCurrency={partner.commissionFixedCurrency}
            keepPct={partner.commissionPct}
            share={
              <Field label={t("form.commission")} hint={t("form.commissionHint")}>
                {/* Native constraints so the browser refuses "12,5" and 150 before
                    the post; the server still validates. */}
                <Input name="commissionPct" type="number" min="0" max="100" step="0.01" defaultValue={partner.commissionPct ?? ""} placeholder="e.g. 12.5" />
              </Field>
            }
          />
          <Field label={t("table.region")}>
            <RegionField maxLength={200} defaultValue={partner.location} placeholder="UK, EU, US, ZA…" />
          </Field>
          <Field label={t("form.startDate")}>
            <DateField name="startDate" defaultValue={partner.startDate ?? ""} />
          </Field>
        </div>
        <Field label={t("form.nature")}>
          <Textarea name="partnershipNature" maxLength={5000} rows={3} defaultValue={partner.partnershipNature ?? ""} />
        </Field>
      </FormSection>

      <FormSection title={t("detail.agreementTitle")}>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="agreementSigned" value="on" defaultChecked={partner.agreementSigned} />
          {t("form.agreementSigned")}
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("form.agreementSignedAt")}>
            <DateField name="agreementSignedAt" defaultValue={partner.agreementSignedAt ?? ""} />
          </Field>
          <Field label={t("form.agreementUrl")}>
            <Input name="agreementUrl" maxLength={500} inputMode="url" defaultValue={partner.agreementUrl ?? ""} placeholder="https://…" />
          </Field>
        </div>
        <Field label={t("form.agreementNotes")}>
          <Textarea name="agreementNotes" maxLength={2000} rows={2} defaultValue={partner.agreementNotes ?? ""} />
        </Field>
      </FormSection>

      <FormSection title={t("detail.paymentTitle")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("form.paymentReference")} hint={t("form.paymentReferenceHint")}>
            <Input name="paymentReference" maxLength={200} defaultValue={partner.paymentReference ?? ""} placeholder="Bank reference / payee id" />
          </Field>
          <Field label={t("form.paymentNotes")} hint={t("form.paymentNotesHint")}>
            <Textarea name="paymentNotes" maxLength={2000} rows={2} defaultValue={partner.paymentNotes ?? ""} />
          </Field>
        </div>
        <Field label={t("form.notes")}>
          <Textarea name="notes" maxLength={5000} rows={2} defaultValue={partner.notes ?? ""} />
        </Field>
      </FormSection>

      <FormSection title={t("detail.contactTitle")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tcon("jobTitle")}>
            <Input name="jobTitle" defaultValue={contact.jobTitle} />
          </Field>
          <Field label={tcon("email")}>
            <Input name="email" type="email" defaultValue={contact.email} />
          </Field>
          <Field label={tcon("mobile")}>
            <Input name="phone" type="tel" defaultValue={contact.phone} />
          </Field>
          <Field label={tcon("linkedinUrl")}>
            <Input name="linkedinUrl" inputMode="url" defaultValue={contact.linkedinUrl} placeholder="linkedin.com/in/…" />
          </Field>
        </div>
      </FormSection>

      <ModalFooter label={t("form.savePartner")} error={state.error} />
    </form>
    </>
  );
}

/**
 * "How they are paid" (PART-12), on a partner's Edit and, from the start, on
 * the partnership lead's Convert (K3): `share`, the form's own share
 * field, or a fixed amount per won deal in one of the workspace's currencies.
 */
export function PaidByFields({
  kind,
  share,
  currencies,
  fixedCentimes,
  fixedCurrency,
  keepPct,
}: {
  kind: Partner["commissionKind"];
  share: ReactNode;
  /** The workspace's currencies, the default first. */
  currencies: string[];
  fixedCentimes?: bigint | null;
  fixedCurrency?: string | null;
  /** A standing share kept while the partner is on a fixed amount, for a switch back. */
  keepPct?: string | null;
}) {
  const t = useTranslations("partners");
  const [paidBy, setPaidBy] = useState(kind);
  return (
    <>
      <Field label={t("form.paidBy")}>
        <Select name="commissionKind" value={paidBy} onChange={(e) => setPaidBy(e.target.value as typeof paidBy)}>
          <option value="share">{t("form.paidByShare")}</option>
          <option value="fixed">{t("form.paidByFixed")}</option>
        </Select>
      </Field>
      {paidBy === "fixed" ? (
        <>
          {keepPct != null ? <input type="hidden" name="commissionPct" value={keepPct} /> : null}
          <Field label={t("form.fixedAmount")} hint={t("form.fixedAmountHint")}>
            <MoneyField
              name="commissionFixedAmount"
              defaultValue={fixedCentimes != null ? (Number(fixedCentimes) / 100).toString() : ""}
              currencyName="commissionFixedCurrency"
              currencies={currencies}
              defaultCurrency={fixedCurrency ?? currencies[0]}
              placeholder="e.g. 1 500"
              required
            />
          </Field>
        </>
      ) : (
        share
      )}
    </>
  );
}
