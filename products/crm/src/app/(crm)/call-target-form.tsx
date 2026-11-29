"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input, Select } from "@brand/react/controls";
import { Choices } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { setMeasureTargetAction, type TargetState } from "./settings/targets/actions";

const PERIODS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "year", label: "Year" },
] as const;
type Period = (typeof PERIODS)[number]["value"];

/**
 * The targets card's Add a target dialog (configuration plan, Day 3, REP-06):
 * what it counts (any report preset with one number), the value and the
 * period, for whoever the Overview shows. Saving one that exists replaces it;
 * 0 removes it. Outreach calls a day or a week are the calling targets.
 */
export function AddTargetForm({ ownerId, measures, current, currencies, defaultCurrency, workingDays }: {
  ownerId?: string;
  measures: Array<{ key: string; title: string; money: boolean }>;
  /** What is set now, by "preset:period". */
  current: Record<string, number>;
  currencies: string[];
  defaultCurrency: string;
  workingDays: number;
}) {
  const [state, action, pending] = useActionState<TargetState, FormData>(setMeasureTargetAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("targetSaved"));
  const [measure, setMeasure] = useState(measures[0]?.key ?? "");
  const [period, setPeriod] = useState<Period>("day");
  const money = measures.find((m) => m.key === measure)?.money ?? false;
  const calls = measure === "outreach_calls";
  return (
    <form ref={formRef} action={action} className="space-y-4">
      <input type="hidden" name="scope" value={ownerId ? "rep" : "team"} />
      {ownerId ? <input type="hidden" name="ownerId" value={ownerId} /> : null}
      <Field label="What it counts" hint="Any one-number report. Its date puts a record in the period.">
        <Select name="measure" value={measure} onChange={(event) => setMeasure(event.target.value)} required>
          {measures.map((m) => <option key={m.key} value={m.key}>{m.title}</option>)}
        </Select>
      </Field>
      <div className="fx-field">
        <span className="fx-label">Per</span>
        <Choices name="period" label="Per" value={period} onChange={setPeriod} options={[...PERIODS]} />
      </div>
      {money ? (
        <Field label="Currency">
          <Select name="currency" defaultValue={defaultCurrency}>
            {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </Field>
      ) : null}
      <Field label="Target"
        hint={calls && period === "week"
          ? `0 removes it. Without one, the week's is the daily target on each working day: ${workingDays} this week.`
          : "0 removes the target."}>
        <Input key={`${measure}:${period}`} name="value" type="number" inputMode="decimal" required min={0} step="any"
          defaultValue={current[`${measure}:${period}`] ?? ""} autoFocus />
      </Field>
      <ModalFooter label="Save target" pendingLabel="Saving…" error={state.error} />
    </form>
  );
}
