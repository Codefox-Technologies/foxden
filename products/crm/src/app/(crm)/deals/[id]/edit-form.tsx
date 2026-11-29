"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { updateDealAction } from "../actions";
import { dateTimeLocalToIso, isoToDateTimeLocal } from "@/modules/deals/datetime";
import { displayZoneOffsetMinutes, zoneOffsetForWallClock } from "@/common/time-zone";
import type { ActionState } from "@codefox/shared/http/action";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input, Select } from "@brand/react/controls";
import { DateField, DateTimeField, MoneyField, useZoneHint } from "@/components/fields";
import { FormSection, ModalFooter } from "@/components/modal";
import { HideableField } from "@/components/hideable-field";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { requiredLabel } from "@/components/required-label";
import { RegionField } from "@/components/region-field";

export function DealEditForm({
  dealId,
  defaults,
  users,
  companies,
  currencies,
  hidden = [],
  required = [],
}: {
  dealId: string;
  defaults: {
    title: string;
    value: string;
    currency: string;
    ownerId: string;
    expectedClose: string;
    location: string;
    companyId: string;
    agreedStartAt: string;
  };
  users: Array<{ id: string; name: string }>;
  companies: Array<{ id: string; name: string }>;
  /** The instance's configured currencies, loaded by the page. The deal's own
   * currency is added to these if it is no longer one of them, so an edit
   * cannot silently re-denominate an existing deal. */
  currencies: string[];
  /** `hidden_fields` (Corwin): a hidden field keeps its value unseen. */
  hidden?: readonly string[];
  /** The keys it needs at its stage (Corwin): marked, and the browser asks for them. */
  required?: readonly string[];
}) {
  const shown = (key: string) => fieldShown(hidden, "deal", key);
  const need = (key: string) => required.includes(key);
  const t = useTranslations("deals");
  const tc = useTranslations("common");
  const zoneHint = useZoneHint();
  // The agreed start is an instant; the field shows its wall clock in the
  // instance's zone, not the reader's machine's (a rep abroad saw a different
  // start from the header's, and saving wrote it back shifted). The offset is
  // resolved per instant so a DST zone is right on both sides of the change.
  const startLocal = defaults.agreedStartAt
    ? isoToDateTimeLocal(defaults.agreedStartAt, displayZoneOffsetMinutes(new Date(defaults.agreedStartAt)))
    : "";
  const bound = updateDealAction.bind(null, dealId);
  const submit = async (previous: ActionState, formData: FormData) => {
    const localStart = String(formData.get("agreedStartAtLocal") ?? "");
    formData.delete("agreedStartAtLocal");
    formData.set(
      "agreedStartAt",
      localStart ? dateTimeLocalToIso(localStart, zoneOffsetForWallClock(localStart)) : "",
    );
    return bound(previous, formData);
  };
  const [state, action, pending] = useActionState<ActionState, FormData>(submit, {});
  // It opens in a dialog from the header and the Details card; saved, it closes.
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("detailsSaved"));

  return (
    <form ref={formRef} action={action} className="space-y-6">
      <FormSection title={t("detail.sections.deal")}>
        <Field label={t("detail.titleField")}>
          <Input name="title" defaultValue={defaults.title} required placeholder={t("new.titlePlaceholder")} data-autofocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={requiredLabel(t("detail.company"), need("companyId"))}>
            <Select name="companyId" defaultValue={defaults.companyId} required={need("companyId")}>
              <option value="">{t("detail.noCompany")}</option>
              {companies.map((company) => (
                <option key={company.id} value={company.id}>{company.name}</option>
              ))}
            </Select>
          </Field>
          <HideableField shown={shown("location")} name="location" keep={defaults.location}>
            <Field label={requiredLabel(t("detail.region"), need("location"))}>
              <RegionField defaultValue={defaults.location} required={need("location")} placeholder={t("detail.regionPlaceholder")} maxLength={120} />
            </Field>
          </HideableField>
        </div>
      </FormSection>
      <div className="grid gap-6 sm:grid-cols-2">
        <FormSection title={t("detail.sections.value")}>
          <Field label={requiredLabel(t("detail.value"), need("valueCentimes"))} hint={t("detail.valueHint")}>
            <MoneyField name="value" required={need("valueCentimes")} defaultValue={defaults.value} currencyName="currency" currencies={currencies} defaultCurrency={defaults.currency} />
          </Field>
        </FormSection>
        <FormSection title={t("detail.sections.owner")}>
          <Field label={requiredLabel(t("detail.owner"), need("ownerId"))}>
            <Select name="ownerId" defaultValue={defaults.ownerId} required={need("ownerId")}>
              <option value="">{tc("unassigned")}</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
        </FormSection>
      </div>
      <FormSection title={t("detail.sections.dates")}>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Field label={requiredLabel(t("detail.expectedCloseField"), need("expectedClose"))}>
            <DateField name="expectedClose" defaultValue={defaults.expectedClose} required={need("expectedClose")} />
          </Field>
          <HideableField shown={shown("agreedStartAt")} name="agreedStartAtLocal" keep={startLocal}>
            <Field label={requiredLabel(t("detail.agreedStart"), need("agreedStartAt"))} hint={t("detail.agreedStartHint", { zone: zoneHint })}>
              <DateTimeField name="agreedStartAtLocal" defaultValue={startLocal} required={need("agreedStartAt")} />
            </Field>
          </HideableField>
        </div>
      </FormSection>
      <ModalFooter label={t("detail.saveEdit")} error={state.error} />
    </form>
  );
}
