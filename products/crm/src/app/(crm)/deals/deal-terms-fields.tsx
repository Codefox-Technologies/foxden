"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Field, Select } from "@/components/ui";
import { DateField, MoneyField } from "@/components/fields";
import { FormSection } from "@/components/modal";
import { requiredKeys } from "@/modules/data-model/required-fields";
import { requiredLabel } from "@/components/required-label";

export interface PipelineOpt {
  id: string;
  name: string;
  stages: Array<{ id: string; name: string }>;
}

/** What a refused submit echoes back, so the fields keep what was typed. */
interface DealTermsValues {
  stageId?: string;
  value?: string;
  currency?: string;
  ownerId?: string;
  expectedClose?: string;
}

/**
 * Pipeline → stage, value + currency, owner + expected close: the terms every
 * new opportunity is opened with, whether from "New opportunity" or from
 * converting a lead. The two forms carried the same fifty lines. `values` is
 * the conversion's echo of a refused submit (see `lib/form-values`); an action
 * that echoes nothing passes nothing and gets the defaults.
 */
export function DealTermsFields({
  pipelines,
  users,
  currencies,
  defaultCurrency,
  defaultOwnerId = "",
  values: v,
  rules = [],
}: {
  pipelines: PipelineOpt[];
  users: Array<{ id: string; name: string }>;
  /** The instance's configured currencies, loaded by the page. */
  currencies: string[];
  defaultCurrency: string;
  defaultOwnerId?: string;
  values?: DealTermsValues;
  /** `required_fields` (Corwin): what the chosen stage needs is marked and asked for. */
  rules?: readonly string[];
}) {
  const t = useTranslations("deals");
  const tc = useTranslations("common");
  const [pipelineId, setPipelineId] = useState(pipelines[0]?.id ?? "");
  const pipeline = pipelines.find((p) => p.id === pipelineId);
  const [stageId, setStageId] = useState(v?.stageId ?? pipeline?.stages[0]?.id ?? "");
  // ponytail: the ladder here keeps the lost stages, which only the server leaves out.
  const need = (key: string) =>
    requiredKeys(rules, "deal", stageId, pipeline?.stages.map((s) => s.id)).includes(key);

  return (
    <>
      <FormSection title={t("detail.sections.pipeline")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("new.pipeline")}>
            <Select
              name="pipelineId"
              value={pipelineId}
              onChange={(e) => {
                setPipelineId(e.target.value);
                setStageId(pipelines.find((p) => p.id === e.target.value)?.stages[0]?.id ?? "");
              }}
            >
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("new.stage")}>
            {/* The echoed stage joins the key on purpose: React ignores a changed
                `defaultValue` on a <select> that is already mounted, so only a
                remount survives the reset. */}
            <Select
              name="stageId"
              key={`${pipelineId}:${v?.stageId ?? ""}`}
              defaultValue={v?.stageId ?? pipeline?.stages[0]?.id}
              onChange={(e) => setStageId(e.target.value)}
            >
              {pipeline?.stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </FormSection>

      <div className="grid gap-6 sm:grid-cols-2">
        <FormSection title={t("detail.sections.value")}>
          <Field label={need("valueCentimes") ? requiredLabel(t("detail.value"), true) : t("new.valueOptional")}>
            {/* Keyed on the echo for the same reason as the stage. */}
            <MoneyField
              key={`${v?.value ?? ""}:${v?.currency ?? ""}`}
              name="value"
              required={need("valueCentimes")}
              defaultValue={v?.value ?? ""}
              placeholder="150 000"
              currencyName="currency"
              currencies={currencies}
              defaultCurrency={v?.currency ?? defaultCurrency}
            />
          </Field>
        </FormSection>
        <FormSection title={t("detail.sections.owner")}>
          <Field label={requiredLabel(t("new.owner"), need("ownerId"))}>
            <Select key={v?.ownerId ?? defaultOwnerId} name="ownerId" required={need("ownerId")} defaultValue={v?.ownerId ?? defaultOwnerId}>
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
        <Field label={requiredLabel(t("new.expectedClose"), need("expectedClose"))} className="sm:w-1/2 sm:pr-3">
          <DateField key={v?.expectedClose ?? ""} name="expectedClose" defaultValue={v?.expectedClose ?? ""} required={need("expectedClose")} />
        </Field>
      </FormSection>
    </>
  );
}
