"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { humanizeOption, lookOf, optionsWithStored, type PicklistLooks } from "@/modules/leads/constants";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { updateLeadContactAction } from "../../leads/actions";
import { updateContactAction } from "../actions";
import type { ActionState } from "@codefox/shared/http/action";
import { Field, Input, Select, Textarea } from "@brand/react/controls";
import { FormSection, ModalFooter } from "@/components/modal";
import { HideableField } from "@/components/hideable-field";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { requiredLabel } from "@/components/required-label";
import { RegionField } from "@/components/region-field";

export function EditContactForm({
  contactId,
  leadId,
  defaults,
  leadSources,
  companySizes,
  looks,
  hidden = [],
  required = [],
}: {
  contactId: string;
  /** When set (the Lead detail page), Lead Source / Vertical / Company Size are
   * saved onto the lead — the record the page displays — not just the contact. */
  leadId?: string;
  defaults: {
    firstName: string;
    lastName: string;
    jobTitle: string;
    email: string;
    phone: string;
    hqPhone: string;
    directPhone: string;
    linkedinUrl: string;
    companyName: string;
    leadSource: string;
    vertical: string;
    companySize: string;
    location: string;
    notes: string;
  };
  /** This instance's configured dropdown options — see `settings/registry.ts`. */
  leadSources: string[];
  companySizes: string[];
  /** Settings → Picklists' labels, which the options read before the catalogue's. */
  looks?: PicklistLooks;
  /** `hidden_fields` (Corwin): a hidden field keeps its value unseen. */
  hidden?: readonly string[];
  /** `"<object>.<key>"` required now (Corwin, `requiredNow`): marked, and the browser asks for them. */
  required?: readonly string[];
}) {
  // The source fields are the lead's on the lead page, the person's here.
  const own = leadId ? "lead" : "contact";
  const shown = (object: string, key: string) => fieldShown(hidden, object, key);
  const need = (...fields: string[]) => fields.some((f) => required.includes(f));
  const t = useTranslations("contacts");
  const tl = useTranslations("leads.new");
  const bound = leadId
    ? updateLeadContactAction.bind(null, contactId, leadId)
    : updateContactAction.bind(null, contactId);
  const [state, action, pending] = useActionState<ActionState, FormData>(bound, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("detailsSaved"));

  const ts = useTranslations("common.sections");
  return (
    <form ref={formRef} action={action} className="space-y-6">
      <FormSection title={ts("person")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("new.firstName")}>
            <Input name="firstName" defaultValue={defaults.firstName} required placeholder="Sara" data-autofocus />
          </Field>
          <Field label={t("new.lastName")}>
            <Input name="lastName" defaultValue={defaults.lastName} placeholder="Al Mansouri" />
          </Field>
          <HideableField shown={shown("contact", "jobTitle")} name="jobTitle" keep={defaults.jobTitle}>
            <Field label={requiredLabel(t("new.jobTitle"), need("contact.jobTitle"))}>
              <Input name="jobTitle" defaultValue={defaults.jobTitle} required={need("contact.jobTitle")} placeholder="CTO, IT Manager…" />
            </Field>
          </HideableField>
          <Field label={requiredLabel(t("table.company"), need(`${own}.companyId`))}>
            <Input name="companyName" defaultValue={defaults.companyName} required={need(`${own}.companyId`)} placeholder="Acme LLC" />
          </Field>
        </div>
      </FormSection>
      <FormSection title={ts("reach")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={requiredLabel(t("new.email"), need("contact.email"))}>
            <Input name="email" type="email" defaultValue={defaults.email} required={need("contact.email")} placeholder="contact@company.com" />
          </Field>
          <Field label={requiredLabel(t("new.mobile"), need("contact.phone"))}>
            <Input name="phone" type="tel" defaultValue={defaults.phone} required={need("contact.phone")} />
          </Field>
          <Field label={t("new.phoneDirect")}>
            <Input name="directPhone" type="tel" defaultValue={defaults.directPhone} placeholder="+1 555 0101" />
          </Field>
          <Field label={t("new.phoneHq")}>
            <Input name="hqPhone" type="tel" defaultValue={defaults.hqPhone} placeholder="+1 555 0100" />
          </Field>
        </div>
        <Field label={requiredLabel(t("new.linkedinUrl"), need("contact.linkedinUrl"))}>
          <Input name="linkedinUrl" defaultValue={defaults.linkedinUrl} required={need("contact.linkedinUrl")} placeholder="linkedin.com/in/username" />
        </Field>
      </FormSection>
      <FormSection title={ts("source")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <HideableField shown={shown(own, "leadSource")} name="leadSource" keep={defaults.leadSource}>
            <Field label={requiredLabel(tl("leadSource"), need(`${own}.leadSource`))}>
              <Select name="leadSource" defaultValue={defaults.leadSource} required={need(`${own}.leadSource`)}>
                <option value="">—</option>
                {optionsWithStored(leadSources, defaults.leadSource, (s) =>
                  lookOf(looks, "lead_source", s)?.label ?? (tl.has(`leadSourceOptions.${s}`) ? tl(`leadSourceOptions.${s}`) : humanizeOption(s)),
                ).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
          </HideableField>
          <HideableField shown={shown(own, "companySize")} name="companySize" keep={defaults.companySize}>
            <Field label={requiredLabel(tl("companySize"), need(`${own}.companySize`))}>
              <Select name="companySize" defaultValue={defaults.companySize} required={need(`${own}.companySize`)}>
                <option value="">—</option>
                {optionsWithStored(companySizes, defaults.companySize, (s) =>
                  lookOf(looks, "company_size", s)?.label ?? (tl.has(`companySizeOptions.${s}`) ? tl(`companySizeOptions.${s}`) : humanizeOption(s)),
                ).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
          </HideableField>
          <HideableField shown={shown(own, "vertical")} name="vertical" keep={defaults.vertical}>
            <Field label={requiredLabel(tl("vertical"), need(`${own}.vertical`))}>
              <Input name="vertical" defaultValue={defaults.vertical} required={need(`${own}.vertical`)} placeholder="Fintech, Logistics, Healthcare…" />
            </Field>
          </HideableField>
          <HideableField shown={shown(own, "location")} name="location" keep={defaults.location}>
            <Field label={requiredLabel(t("edit.region"), need(`${own}.location`))}>
              <RegionField defaultValue={defaults.location} required={need(`${own}.location`)} placeholder="City, Country" />
            </Field>
          </HideableField>
        </div>
      </FormSection>
      <FormSection title={ts("notes")}>
        <Field label={t("new.notes")} className="[&>.fx-label]:sr-only">
          <Textarea name="notes" rows={3} defaultValue={defaults.notes} placeholder="Context, next steps, anything worth remembering" />
        </Field>
      </FormSection>
      <ModalFooter label={leadId ? t("edit.saveLead") : t("edit.saveContact")} error={state.error} />
    </form>
  );
}
