"use client";

import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { FormSection, ModalFooter } from "@/components/modal";
import { humanizeOption, lookOf, picklistDefault, type PicklistLooks } from "@/modules/leads/constants";
import { CustomFieldInputs } from "@/components/record/custom-field-inputs";
import type { CustomField } from "@/modules/custom-fields/values";
import { createLeadAction, type LeadActionState } from "./actions";
import { HideableField } from "@/components/hideable-field";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { LEAD_LADDER, requiredKeys, requiredNow } from "@/modules/data-model/required-fields";
import { requiredLabel } from "@/components/required-label";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { RegionField } from "@/components/region-field";

export function NewLeadForm({
  leadSources,
  companySizes,
  defaultCompany,
  next,
  looks,
  customFields = [],
  hidden = [],
  rules = [],
  routingHref,
}: {
  /** This instance's configured dropdown options — see `settings/registry.ts`. */
  leadSources: string[];
  companySizes: string[];
  /** The company page's Add person: the person is at this company. */
  defaultCompany?: string;
  /** Where a saved lead lands instead of the Leads list (a company page). */
  next?: string;
  /** Settings → Picklists' labels, and the default each dropdown starts on. */
  looks?: PicklistLooks;
  /** The leads' own fields (Settings → Customize), asked for as the lead is made (Corwin). */
  customFields?: readonly CustomField[];
  /** `hidden_fields` (Corwin): a hidden field is not asked for. */
  hidden?: readonly string[];
  /** `required_fields` (Corwin): what a new lead and its person need is marked and asked for. */
  rules?: readonly string[];
  /** An admin's way to the lead routing rules (PROC-10): who gets the leads nobody adds by hand. */
  routingHref?: string;
}) {
  const shown = (object: string, key: string) => fieldShown(hidden, object, key);
  const required = [...requiredNow(rules, "lead", STAGE_KEY.start, LEAD_LADDER), ...requiredNow(rules, "contact")];
  const need = (...fields: string[]) => fields.some((f) => required.includes(f));
  const t = useTranslations("leads");
  const tc = useTranslations("common");
  const tco = useTranslations("contacts");
  const ts = useTranslations("common.sections");
  const [state, action, pending] = useActionState<LeadActionState, FormData>(
    createLeadAction,
    {},
  );
  // React 19 resets this form on every submit, so a field survives a refusal
  // only if its `defaultValue` says what was typed. `values` is the action's
  // echo of the submission, set on refusals only — see `lib/form-values`.
  const v = state.values;

  return (
    <form action={action} className="space-y-6">
      {next ? <input type="hidden" name="next" defaultValue={v?.next ?? next} /> : null}
      <FormSection title={ts("person")}>
        <Field label={t("new.name")}>
          <Input name="name" required defaultValue={v?.name ?? ""} placeholder="Amina Haddad" data-autofocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <HideableField shown={shown("contact", "jobTitle")} name="jobTitle">
            <Field label={requiredLabel(tco("new.jobTitle"), need("contact.jobTitle"))}>
              <Input name="jobTitle" defaultValue={v?.jobTitle ?? ""} required={need("contact.jobTitle")} placeholder={tco("new.jobTitlePlaceholder")} />
            </Field>
          </HideableField>
          <Field label={requiredLabel(t("new.company"), need("lead.companyId", "contact.companyId"))}>
            <Input name="company" defaultValue={v?.company ?? defaultCompany ?? ""} required={need("lead.companyId", "contact.companyId")} placeholder="Acme LLC" />
          </Field>
        </div>
      </FormSection>
      <FormSection title={ts("reach")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={requiredLabel(t("new.email"), need("contact.email"))}>
            <Input name="email" type="email" defaultValue={v?.email ?? ""} required={need("contact.email")} placeholder="contact@company.com" />
          </Field>
          <Field label={requiredLabel(tco("new.mobile"), need("contact.phone"))} hint={tco("new.phoneHint")}>
            <Input name="phone" type="tel" defaultValue={v?.phone ?? ""} required={need("contact.phone")} />
          </Field>
          <Field label={tco("new.phoneDirect")}>
            <Input name="directPhone" type="tel" defaultValue={v?.directPhone ?? ""} placeholder="+1 555 0101" />
          </Field>
          <Field label={tco("new.phoneHq")}>
            <Input name="hqPhone" type="tel" defaultValue={v?.hqPhone ?? ""} placeholder="+1 555 0100" />
          </Field>
        </div>
        <Field label={requiredLabel(tco("new.linkedinUrl"), need("contact.linkedinUrl"))}>
          <Input
            name="linkedinUrl"
            required={need("contact.linkedinUrl")}
            inputMode="url"
            defaultValue={v?.linkedinUrl ?? ""}
            placeholder="https://linkedin.com/in/username"
          />
        </Field>
      </FormSection>
      <FormSection title={ts("source")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <HideableField shown={shown("lead", "leadSource")} name="leadSource">
            <Field label={requiredLabel(t("new.leadSource"), need("lead.leadSource"))}>
              {/* The `key` is what makes a picker's echo stick: React ignores a
                  changed `defaultValue` on a <select> that is already mounted, so
                  without the remount the reset would snap it back to "—". */}
              <Select key={v?.leadSource ?? ""} name="leadSource" required={need("lead.leadSource")} defaultValue={v?.leadSource ?? picklistDefault(looks, "lead_source", leadSources)}>
                <option value="">—</option>
                {leadSources.map((s) => (
                  <option key={s} value={s}>
                    {lookOf(looks, "lead_source", s)?.label ?? (t.has(`new.leadSourceOptions.${s}`) ? t(`new.leadSourceOptions.${s}`) : humanizeOption(s))}
                  </option>
                ))}
              </Select>
            </Field>
          </HideableField>
          <HideableField shown={shown("lead", "companySize")} name="companySize">
            <Field label={requiredLabel(t("new.companySize"), need("lead.companySize"))}>
              <Select key={v?.companySize ?? ""} name="companySize" required={need("lead.companySize")} defaultValue={v?.companySize ?? picklistDefault(looks, "company_size", companySizes)}>
                <option value="">—</option>
                {companySizes.map((s) => (
                  <option key={s} value={s}>
                    {lookOf(looks, "company_size", s)?.label ?? (t.has(`new.companySizeOptions.${s}`) ? t(`new.companySizeOptions.${s}`) : humanizeOption(s))}
                  </option>
                ))}
              </Select>
            </Field>
          </HideableField>
          <HideableField shown={shown("lead", "vertical")} name="vertical">
            <Field label={requiredLabel(t("new.vertical"), need("lead.vertical"))}>
              <Input name="vertical" defaultValue={v?.vertical ?? ""} required={need("lead.vertical")} placeholder="Fintech, Logistics, Healthcare…" />
            </Field>
          </HideableField>
          <HideableField shown={shown("lead", "location")} name="location">
            <Field label={requiredLabel(t("new.region"), need("lead.location", "contact.location"))}>
              <RegionField defaultValue={v?.location} required={need("lead.location", "contact.location")} placeholder="UK, EU, US, ZA…" />
            </Field>
          </HideableField>
        </div>
        <HideableField shown={shown("lead", "message")} name="message">
          <Field label={t("new.message")}>
            <Textarea
              name="message"
              rows={3}
              defaultValue={v?.message ?? ""}
              placeholder="How did they get in touch, and what do they need?"
            />
          </Field>
        </HideableField>
      </FormSection>
      {customFields.length > 0 ? (
        <FormSection title={ts("more")}>
          <CustomFieldInputs fields={customFields} values={v} required={requiredKeys(rules, "lead", STAGE_KEY.start, LEAD_LADDER)} />
        </FormSection>
      ) : null}

      {state.duplicate ? (
        <div className="rounded-lg border border-warning-300 bg-warning-50 px-3 py-2 text-xs text-warning-800">
          <p>
            This looks like a duplicate of{" "}
            <a
              href={`/contacts/${state.duplicate.contactId}`}
              className="font-medium underline"
              target="_blank"
              rel="noreferrer"
            >
              {state.duplicate.name}
            </a>
            .
          </p>
          {state.duplicate.reason === "person_company" ? (
            // Only the fuzzy person+company match can be overridden — a shared
            // email/mobile is a hard identity that can't be duplicated.
            <label className="mt-2 flex items-center gap-2 font-medium">
              <input type="checkbox" name="createAnyway" defaultChecked={v?.createAnyway === "on"} />
              Not a duplicate: create anyway
            </label>
          ) : (
            <p className="mt-1 text-warning-700">
              Same {state.duplicate.reason}; open the existing record instead.
            </p>
          )}
        </div>
      ) : null}

      {routingHref ? (
        <p className="text-xs text-muted-foreground">
          {t("new.routingHint")}{" "}
          <a href={routingHref} className="font-medium text-[var(--fx-accent-ink)] underline-offset-2 hover:underline">
            {t("new.routingLink")}
          </a>
        </p>
      ) : null}
      <ModalFooter label={t("new.create")} pendingLabel={tc("creating")} pending={pending} error={state.error} />
    </form>
  );
}
