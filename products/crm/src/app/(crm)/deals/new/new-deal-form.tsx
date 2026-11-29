"use client";

import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { Field, Input, LinkButton, Select } from "@/components/ui";
import { FormSection, InlineChecks, ModalFooter } from "@/components/modal";
import { DealTermsFields, type PipelineOpt } from "../deal-terms-fields";
import { cn } from "@/lib/utils";
import { createDealAction } from "../actions";
import type { ActionState } from "@codefox/shared/http/action";
import { CustomFieldInputs } from "@/components/record/custom-field-inputs";
import type { CustomField } from "@/modules/custom-fields/values";
import { HideableField } from "@/components/hideable-field";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { requiredKeys } from "@/modules/data-model/required-fields";
import { requiredLabel } from "@/components/required-label";
import { RegionField } from "@/components/region-field";

export function NewDealForm({
  pipelines,
  contacts,
  contactsTotal,
  users,
  currencies,
  defaultCurrency,
  defaultContactId,
  defaultOwnerId,
  embedded = false,
  customFields = [],
  hidden = [],
  rules = [],
}: {
  pipelines: PipelineOpt[];
  contacts: Array<{ id: string; label: string }>;
  /** How many contacts exist, when the caller capped the list it passed. The
   *  hint lives here rather than on the page because two pages mount this form
   *  with a capped list and a third passes exactly one contact on purpose. */
  contactsTotal?: number;
  users: Array<{ id: string; name: string }>;
  /** The instance's configured currencies — loaded by the page, because a
   * client component cannot read settings. */
  currencies: string[];
  defaultCurrency: string;
  defaultContactId?: string;
  /** Who owns it unless somebody picks another: the person making it, so its tasks are never nobody's. */
  defaultOwnerId?: string;
  embedded?: boolean;
  /** The opportunities' own fields (Settings → Customize), asked for as the deal is made (Corwin). */
  customFields?: readonly CustomField[];
  /** `hidden_fields` (Corwin): a hidden field is not asked for. */
  hidden?: readonly string[];
  /** `required_fields` (Corwin). Here the ones required always; the terms below follow the stage picked. */
  rules?: readonly string[];
}) {
  const shown = (key: string) => fieldShown(hidden, "deal", key);
  const always = requiredKeys(rules, "deal");
  const t = useTranslations("deals");
  const tc = useTranslations("common");
  const ts = useTranslations("common.sections");
  const [state, action, pending] = useActionState<ActionState, FormData>(
    createDealAction,
    {},
  );

  const form = (
    <form action={action} className={cn("space-y-6", !embedded && "px-5 pt-5 sm:px-6 sm:pt-6")}>
      <FormSection title={t("detail.sections.deal")}>
        <Field label={t("new.dealTitle")}>
          <Input name="title" required placeholder={t("new.titlePlaceholder")} data-autofocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          {/* The cap goes through `hint` rather than a sibling paragraph: a second
              child stops `Field` cloning the control, and the hint would stop being
              read as the field's description. */}
          <Field
            label={t("new.contact")}
            hint={
              contactsTotal !== undefined && contactsTotal > contacts.length
                ? t("new.contactsCapped", { shown: contacts.length, total: contactsTotal })
                : undefined
            }
          >
            <Select name="contactId" required defaultValue={defaultContactId ?? ""}>
              <option value="" disabled>
                {t("new.selectContact")}
              </option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
          <HideableField shown={shown("location")} name="location">
            <Field label={requiredLabel(t("detail.region"), always.includes("location"))}>
              <RegionField required={always.includes("location")} placeholder={t("detail.regionPlaceholder")} maxLength={120} />
            </Field>
          </HideableField>
        </div>
      </FormSection>

      <DealTermsFields
        pipelines={pipelines}
        users={users}
        defaultOwnerId={defaultOwnerId}
        currencies={currencies}
        defaultCurrency={defaultCurrency}
        rules={rules}
      />
      {customFields.length > 0 ? (
        <FormSection title={ts("more")}>
          <CustomFieldInputs fields={customFields} required={always} />
        </FormSection>
      ) : null}

      {/* On its own page (opened from ⌘K) the footer is the card's foot, with
          the Cancel a dialog draws for itself. */}
      <ModalFooter
        label={t("new.createDeal")}
        pendingLabel={tc("creating")}
        pending={pending}
        error={state.error}
        secondary={embedded ? undefined : <LinkButton href="/deals" variant="ghost">{tc("cancel")}</LinkButton>}
        className={embedded ? undefined : "-mx-5 border-t border-border px-5 py-4 sm:-mx-6 sm:px-6"}
      />
    </form>
  );
  // In a dialog the dialog checks the fields; on the page the card does.
  return embedded ? form : <InlineChecks className="fx-card overflow-hidden">{form}</InlineChecks>;
}
