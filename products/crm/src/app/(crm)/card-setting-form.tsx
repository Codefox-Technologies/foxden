"use client";

import { useRef } from "react";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input, Select } from "@brand/react/controls";
import type { ActionState } from "@codefox/shared/http/action";
import { ModalFooter } from "@/components/modal";
import { saveCardSettingAction, type CardSettingKey } from "./card-setting-actions";

export interface CardSettingField {
  name: string;
  label: string;
  /** Null: not set yet, an empty box. */
  value: number | string | null;
  hint?: string;
  max: number;
  /** A list typed as text, comma-separated (task_reminder_minutes), rather than one number. */
  list?: true;
  /** Words typed as text, up to `max` characters (a quote number's prefix, outbound_agent_post_formats), rather than a number. */
  text?: true;
  /** One of these, picked (prediction_model), rather than a number. */
  options?: Array<{ value: string; label: string }>;
  /** The number's step, where it is not a whole number (prediction_temperature, 0.01). */
  step?: number;
  /** May be saved blank, which clears it (expected_commission_pct). */
  optional?: boolean;
  /** A heading over this field and the ones after it that share it, laid two to a row (deal_attention, Corwin). */
  section?: string;
  /** Folded under a closed disclosure with this summary, with the fields after it that share it: the maths most never change. */
  more?: string;
  /** What a fresh install has, said under the box. */
  byDefault?: number | string;
}

/** A list of boxes to tick, posted as `choice` (a setting that is a list, as reply_task_sources). */
export interface CardSettingChoices {
  options: Array<{ value: string; label: string }>;
  checked: string[];
  hint?: string;
}

const checkCls = "mt-0.5 size-4 shrink-0 accent-[var(--fx-accent-fill)]";

/** One card's own number(s) or list, saved through the same rules as set_setting. */
export function CardSettingForm({ setting, fields = [], choices }: { setting: CardSettingKey; fields?: CardSettingField[]; choices?: CardSettingChoices }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveCardSettingAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  useCloseDialogOnSuccess(formRef, pending, state.error);
  return (
    <form ref={formRef} action={action} className="space-y-4">
      <input type="hidden" name="key" value={setting} />
      {blocks(fields).map((block) => {
        const boxes = block.fields.map((field) => <SettingInput key={field.name} field={field} first={field === fields[0]} />);
        const laid = block.section ? <div className="grid items-start gap-3 sm:grid-cols-2">{boxes}</div> : boxes;
        return (
          <div key={block.key} className="space-y-3">
            {block.heading ? <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{block.heading}</h3> : null}
            {block.more ? (
              <details className="rounded-lg border border-border px-3 py-2 [&[open]>summary]:mb-3">
                <summary className="cursor-pointer text-sm font-medium">{block.more}</summary>
                {laid}
              </details>
            ) : laid}
          </div>
        );
      })}
      {choices ? (
        <fieldset className="space-y-2">
          {choices.options.map((option) => (
            <label key={option.value} className="flex items-start gap-3 text-sm">
              <input type="checkbox" name="choice" value={option.value} defaultChecked={choices.checked.includes(option.value)} className={checkCls} />
              <span>{option.label}</span>
            </label>
          ))}
          {choices.hint ? <p className="text-xs leading-relaxed text-muted-foreground">{choices.hint}</p> : null}
        </fieldset>
      ) : null}
      <ModalFooter label="Save" pendingLabel="Saving…" error={state.error} />
    </form>
  );
}

/** Consecutive fields sharing a section and a disclosure, each heading said once. */
function blocks(fields: CardSettingField[]) {
  const out: Array<{ key: string; heading?: string; section?: string; more?: string; fields: CardSettingField[] }> = [];
  for (const field of fields) {
    const last = out.at(-1);
    if (last && last.section === field.section && last.more === field.more) last.fields.push(field);
    else out.push({ key: field.name, section: field.section, more: field.more, heading: field.section !== last?.section ? field.section : undefined, fields: [field] });
  }
  return out;
}

function SettingInput({ field, first }: { field: CardSettingField; first: boolean }) {
  const hint = field.byDefault === undefined ? field.hint : [field.hint, `Default ${field.byDefault}.`].filter(Boolean).join(" ");
  return (
    <Field label={field.label} hint={hint}>
      {field.options ? (
        <Select name={field.name} defaultValue={String(field.value ?? "")} required>
          {field.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      ) : field.text ? (
        <Input name={field.name} type="text" required={!field.optional} maxLength={field.max} defaultValue={field.value ?? ""} autoFocus={first} />
      ) : field.list ? (
        <Input name={field.name} type="text" inputMode="numeric" required={!field.optional} defaultValue={field.value ?? ""} autoFocus={first} />
      ) : (
        <Input name={field.name} type="number" inputMode="numeric" required={!field.optional} min={0} max={field.max} step={field.step ?? 1} defaultValue={field.value ?? ""} autoFocus={first} />
      )}
    </Field>
  );
}
