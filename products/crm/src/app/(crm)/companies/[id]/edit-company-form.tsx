"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { humanizeOption, lookOf, type PicklistLooks } from "@/modules/leads/constants";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { FormSection, ModalFooter } from "@/components/modal";
import { updateCompanyAction } from "../actions";
import type { ActionState } from "@codefox/shared/http/action";
import { HideableField } from "@/components/hideable-field";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { requiredKeys } from "@/modules/data-model/required-fields";
import { requiredLabel } from "@/components/required-label";
import { RegionField } from "@/components/region-field";

export function EditCompanyForm({
  companyId,
  defaults,
  owners,
  contacts,
  companySizes,
  looks,
  hidden = [],
  rules = [],
}: {
  companyId: string;
  defaults: {
    name: string;
    website: string;
    phone: string;
    notes: string;
    linkedinUrl: string;
    vertical: string;
    companySize: string;
    location: string;
    accountOwnerId: string;
    primaryContactId: string;
    decisionMakerId: string;
  };
  owners: { id: string; name: string }[];
  contacts: { id: string; name: string }[];
  /** This instance's configured size bands — see `settings/registry.ts`. */
  companySizes: string[];
  /** Settings → Picklists' labels, which the bands read before the catalogue's. */
  looks?: PicklistLooks;
  /** `hidden_fields` (Corwin): a hidden field keeps its value unseen. */
  hidden?: readonly string[];
  /** `required_fields` (Corwin): a required field is marked and the browser asks for it. */
  rules?: readonly string[];
}) {
  const shown = (key: string) => fieldShown(hidden, "company", key);
  const need = (key: string) => requiredKeys(rules, "company").includes(key);
  const t = useTranslations("companies.detail");
  const tc = useTranslations("common");
  const ts = useTranslations("leads.new");
  const [state, action, pending] = useActionState<ActionState, FormData>(
    updateCompanyAction.bind(null, companyId),
    {},
  );
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("detailsSaved"));

  const tsec = useTranslations("common.sections");
  return (
    <form ref={formRef} action={action} className="space-y-6">
      <FormSection title={tsec("company")}>
        <Field label={t("fields.name")}>
          <Input name="name" defaultValue={defaults.name} required data-autofocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <HideableField shown={shown("vertical")} name="vertical" keep={defaults.vertical}>
            <Field label={requiredLabel(t("fields.vertical"), need("vertical"))}>
              <Input name="vertical" defaultValue={defaults.vertical} required={need("vertical")} placeholder="Fintech, Logistics, Healthcare…" />
            </Field>
          </HideableField>
          <HideableField shown={shown("companySize")} name="companySize" keep={defaults.companySize}>
            <Field label={requiredLabel(t("fields.companySize"), need("companySize"))}>
              <Select name="companySize" defaultValue={defaults.companySize} required={need("companySize")}>
                <option value="">—</option>
                {companySizes.map((s) => (
                  <option key={s} value={s}>
                    {lookOf(looks, "company_size", s)?.label ?? (ts.has(`companySizeOptions.${s}`) ? ts(`companySizeOptions.${s}`) : humanizeOption(s))}
                  </option>
                ))}
              </Select>
            </Field>
          </HideableField>
        </div>
      </FormSection>
      <FormSection title={tsec("reach")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={requiredLabel(t("fields.website"), need("website"))}>
            <Input name="website" defaultValue={defaults.website} required={need("website")} placeholder="acme.com" />
          </Field>
          <Field label={requiredLabel(t("fields.linkedinUrl"), need("linkedinUrl"))}>
            <Input name="linkedinUrl" defaultValue={defaults.linkedinUrl} required={need("linkedinUrl")} placeholder="linkedin.com/company/acme" />
          </Field>
          <Field label={requiredLabel(t("fieldPhone"), need("phone"))}>
            <Input name="phone" type="tel" defaultValue={defaults.phone} required={need("phone")} placeholder="+1 555 0100" />
          </Field>
          <HideableField shown={shown("location")} name="location" keep={defaults.location}>
            <Field label={requiredLabel(t("fieldRegion"), need("location"))}>
              <RegionField defaultValue={defaults.location} required={need("location")} placeholder="Country or region" />
            </Field>
          </HideableField>
        </div>
      </FormSection>
      <FormSection title={t("sectionPeople")}>
        <Field label={requiredLabel(t("fields.accountOwner"), need("accountOwnerId"))}>
          <Select name="accountOwnerId" defaultValue={defaults.accountOwnerId} required={need("accountOwnerId")}>
            <option value="">{tc("unassigned")}</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <HideableField shown={shown("primaryContactId")} name="primaryContactId" keep={defaults.primaryContactId}>
            <Field label={t("fields.primaryContact")}>
              <Select name="primaryContactId" defaultValue={defaults.primaryContactId}>
                <option value="">{tc("none")}</option>
                {contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          </HideableField>
          <HideableField shown={shown("decisionMakerId")} name="decisionMakerId" keep={defaults.decisionMakerId}>
            <Field label={t("fields.decisionMaker")}>
              <Select name="decisionMakerId" defaultValue={defaults.decisionMakerId}>
                <option value="">{tc("none")}</option>
                {contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          </HideableField>
        </div>
      </FormSection>
      <FormSection title={tsec("notes")}>
        <Field label={tsec("notes")} className="[&>.fx-label]:sr-only">
          <Textarea name="notes" rows={3} defaultValue={defaults.notes} placeholder="Context, next steps, anything worth remembering" />
        </Field>
      </FormSection>
      <ModalFooter label={t("saveCompany")} error={state.error} />
    </form>
  );
}
