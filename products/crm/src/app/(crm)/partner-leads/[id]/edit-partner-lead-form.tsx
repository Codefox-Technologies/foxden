"use client";

import { useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import type { ActionState } from "@codefox/shared/http/action";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { FormSection, ModalFooter } from "@/components/modal";
import { patchContactFieldAction } from "../../contacts/actions";
import { updatePartnerLeadAction } from "../actions";
import { RegionField } from "@/components/region-field";

/** The person's details, edited here and saved on their contact as the page's inline fields did. */
const CONTACT_FIELDS = ["jobTitle", "email", "phone", "directPhone", "hqPhone", "linkedinUrl"] as const;
type ContactField = (typeof CONTACT_FIELDS)[number];

/**
 * The partnership lead page's one Edit dialog, as the partner page has: the
 * kind, the nature of the partnership and the region (one save through
 * `updatePartnerLeadAction`), then each changed detail of their person.
 */
export function EditPartnerLeadForm({
  partnerLeadId,
  contactId,
  nature,
  kind,
  location,
  contact,
  kinds,
  editKinds,
}: {
  partnerLeadId: string;
  contactId: string;
  nature: string;
  kind: string;
  location: string;
  contact: Record<ContactField, string>;
  /** The partner kinds on offer, in the list's order, the record's own kept even once archived. */
  kinds: readonly { value: string; label: string }[];
  /** An admin's "Edit list…" for them, outside the form: the editor has forms of its own. */
  editKinds?: ReactNode;
}) {
  const t = useTranslations("partnerLeads");
  const tp = useTranslations("partners.detail");
  const tcon = useTranslations("contacts.new");
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<ActionState, FormData>(async (prev, formData) => {
    const saved = await updatePartnerLeadAction(partnerLeadId, prev, formData);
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
      <FormSection title={tp("partnership")}>
        <Field label={t("detail.kind")} hint={t("new.kindHint")}>
          <Select name="kind" defaultValue={kind}>
            {kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("detail.natureTitle")} hint={t("detail.natureHint")}>
          <Textarea name="partnershipNature" rows={4} maxLength={5000} defaultValue={nature} />
        </Field>
        <Field label={t("table.region")}>
          <RegionField maxLength={200} defaultValue={location} placeholder="UK, EU, US, ZA…" />
        </Field>
      </FormSection>

      <FormSection title={t("detail.contact")}>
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
          <Field label={tcon("phoneDirect")}>
            <Input name="directPhone" type="tel" defaultValue={contact.directPhone} />
          </Field>
          <Field label={tcon("phoneHq")}>
            <Input name="hqPhone" type="tel" defaultValue={contact.hqPhone} />
          </Field>
          <Field label={tcon("linkedinUrl")}>
            <Input name="linkedinUrl" inputMode="url" defaultValue={contact.linkedinUrl} placeholder="linkedin.com/in/…" />
          </Field>
        </div>
      </FormSection>

      <ModalFooter label={t("detail.saveEdit")} error={state.error} />
    </form>
    </>
  );
}
