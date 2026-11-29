"use client";

import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { Field, Input, Select } from "@/components/ui";
import { requiredKeys } from "@/modules/data-model/required-fields";
import { requiredLabel } from "@/components/required-label";
import { humanizeOption } from "@/modules/leads/constants";
import { ModalFooter } from "@/components/modal";
import { createCompanyAction } from "./actions";
import type { ActionState } from "@codefox/shared/http/action";
import { CustomFieldInputs } from "@/components/record/custom-field-inputs";
import type { CustomField } from "@/modules/custom-fields/values";

/** The company fields this form asks for only while they are required (Corwin), each a box of its own. */
const EXTRA = ["phone", "linkedinUrl", "vertical", "location"] as const;

/**
 * `customFields`: the companies' own fields (Settings → Customize), asked for as the company is made (Corwin).
 * `rules` (`required_fields`, Corwin): a required field is marked, and one this short form does not
 * usually ask for is added to it.
 */
export function NewCompanyForm({
  customFields = [],
  rules = [],
  companySizes = [],
}: {
  customFields?: readonly CustomField[];
  rules?: readonly string[];
  companySizes?: readonly string[];
}) {
  const required = requiredKeys(rules, "company");
  const td = useTranslations("companies.detail");
  const t = useTranslations("companies");
  const tc = useTranslations("common");
  const [state, action, pending] = useActionState<ActionState, FormData>(
    createCompanyAction,
    {},
  );

  return (
    <form action={action} className="space-y-4">
      <Field label={t("nameLabel")}>
        <Input name="name" required data-autofocus placeholder={t("namePlaceholder")} />
      </Field>
      <Field label={requiredLabel(t("websiteLabel"), required.includes("website"))} hint={t("websiteHint")}>
        <Input name="website" inputMode="url" placeholder="https://acme.com" required={required.includes("website")} />
      </Field>
      {EXTRA.filter((key) => required.includes(key)).map((key) => (
        <Field key={key} label={requiredLabel(td(key === "phone" ? "fieldPhone" : key === "location" ? "fieldRegion" : `fields.${key}`), true)}>
          <Input name={key} type={key === "phone" ? "tel" : undefined} required />
        </Field>
      ))}
      {required.includes("companySize") ? (
        <Field label={requiredLabel(td("fields.companySize"), true)}>
          <Select name="companySize" required defaultValue="">
            <option value="">—</option>
            {companySizes.map((s) => (
              <option key={s} value={s}>
                {humanizeOption(s)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <CustomFieldInputs fields={customFields} required={required} />
      <ModalFooter label={t("createCompany")} pendingLabel={tc("creating")} pending={pending} error={state.error} />
    </form>
  );
}
