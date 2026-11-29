"use client";

import { type ReactNode } from "react";
import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { FormSection, ModalFooter } from "@/components/modal";
import { createPartnerLeadAction } from "./actions";
import type { ActionState } from "@codefox/shared/http/action";
import { RegionField } from "@/components/region-field";

export function NewPartnerLeadForm({
  kinds,
  editKinds,
}: {
  /** The partner kinds on offer, in the list's order, the record's own kept even once archived. */
  kinds: readonly { value: string; label: string }[];
  /** An admin's "Edit list…" for them, outside the form: the editor has forms of its own. */
  editKinds?: ReactNode;
}) {
  const t = useTranslations("partnerLeads");
  const tc = useTranslations("common");
  const tco = useTranslations("contacts");
  const ts = useTranslations("common.sections");
  const tp = useTranslations("partners.detail");
  const [state, action, pending] = useActionState<ActionState, FormData>(
    createPartnerLeadAction,
    {},
  );

  return (
    <>
    {editKinds ? <div className="mb-1 flex justify-end">{editKinds}</div> : null}
    <form action={action} className="space-y-6">
      <FormSection title={ts("person")}>
        <Field label={t("new.name")}>
          <Input name="name" required placeholder="Amina Haddad" data-autofocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tco("new.jobTitle")}>
            <Input name="jobTitle" placeholder={tco("new.jobTitlePlaceholder")} />
          </Field>
          <Field label={t("new.company")}>
            <Input name="company" placeholder="Acme LLC" />
          </Field>
        </div>
      </FormSection>
      <FormSection title={ts("reach")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("new.email")}>
            <Input name="email" type="email" placeholder="contact@company.com" />
          </Field>
          <Field label={tco("new.mobile")} hint={tco("new.phoneHint")}>
            <Input name="phone" type="tel" />
          </Field>
          <Field label={tco("new.phoneDirect")}>
            <Input name="directPhone" type="tel" placeholder="+1 555 0101" />
          </Field>
          <Field label={tco("new.phoneHq")}>
            <Input name="hqPhone" type="tel" placeholder="+1 555 0100" />
          </Field>
          <Field label={tco("new.linkedinUrl")}>
            <Input name="linkedinUrl" inputMode="url" placeholder="https://linkedin.com/in/username" />
          </Field>
          <Field label={t("new.region")}>
            <RegionField placeholder="UK, EU, US, ZA…" />
          </Field>
        </div>
      </FormSection>
      <FormSection title={tp("partnership")}>
        <Field label={t("new.kind")} hint={t("new.kindHint")}>
          <Select name="kind" defaultValue={kinds[0]?.value}>
            {kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("new.partnershipNature")} hint={t("new.partnershipNatureHint")}>
          <Textarea
            name="partnershipNature"
            rows={3}
            placeholder="How could they partner with us and bring business?"
          />
        </Field>
        <Field label={t("new.message")}>
          <Textarea name="message" rows={2} placeholder="How did they get in touch?" />
        </Field>
      </FormSection>

      <ModalFooter label={t("new.create")} pendingLabel={tc("creating")} pending={pending} error={state.error} />
    </form>
    </>
  );
}
