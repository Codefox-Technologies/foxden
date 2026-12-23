"use client";

import { Select } from "@/packages/brand/react/controls";
import { useId, useRef, useState } from "react";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import { NEVER_REQUIRED, TEXT_DEFAULT_KINDS } from "@/lib/ui/board-builder";
import { notifiesOnAssign } from "@/lib/core/roles";
import { WatchFields } from "./ActivityColumn";
import { LabelEditor, useLabels } from "./LabelEditor";
import { useConfigure, verb } from "./useConfigure";

/**
 * One change set on Save; the labels save on their own Apply. `onDone` after a save or Cancel; `focusName` for
 * a column just added.
 */
export function ColumnSettingsBody({ field, defs, onDone, focusName = false }: { field: FieldDef; defs: ObjectTypeDef; onDone: () => void; focusName?: boolean }) {
  const { change, instant } = useConfigure();
  const labels = useLabels();
  const defaultText = field.defaultValue === null || field.defaultValue === undefined ? ""
    : field.type === "select" ? field.options.choices?.find((c) => c.id === field.defaultValue)?.label ?? "" : String(field.defaultValue);
  const nameInput = useRef<HTMLInputElement>(null);
  const nameErrorId = useId();
  const [nameInvalid, setNameInvalid] = useState(false);
  const [name, setName] = useState(field.name);
  const [desc, setDesc] = useState(field.description ?? "");
  const [watch, setWatch] = useState<string[]>(field.options.watch ?? []);
  const [clock, setClock] = useState(field.options.clock ?? "24h");
  const [unit, setUnit] = useState(field.options.unit?.text ?? "");
  const [position, setPosition] = useState(field.options.unit?.at ?? "suffix");
  const [currency, setCurrency] = useState(field.options.currency ?? "");
  const calculated = ["formula", "lookup", "rollup"].includes(field.type) && field.options.resultType === "number" && field.options.agg !== "progress";
  const [required, setRequired] = useState(field.required);
  const [dflt, setDflt] = useState(defaultText);
  const [locked, setLocked] = useState(field.locked);
  // A person column tells the people it names, unless turned off here or from its header.
  const person = field.type === "person" || field.type === "people";
  const [notify, setNotify] = useState(notifiesOnAssign(field));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasLabels = ["status", "select", "multi_select", "tags"].includes(field.type);

  async function save() {
    if (!name.trim()) {
      setNameInvalid(true);
      nameInput.current?.focus();
      return;
    }
    const set: Record<string, unknown> = {};
    if (watch.join() !== (field.options.watch ?? []).join()) set.watch = watch.map((id) => defs.fields.find((f) => f.id === id)?.key ?? id);
    if (clock !== (field.options.clock ?? "24h")) set.clock = clock;
    if (currency !== (field.options.currency ?? "")) set.currency = currency || null;
    if (unit.trim() !== (field.options.unit?.text ?? "") || (unit.trim() && position !== field.options.unit?.at))
      set.unit = unit.trim() ? { text: unit.trim(), at: position } : null;
    if (name.trim() !== field.name) set.name = name.trim();
    if ((desc.trim() || null) !== (field.description ?? null)) set.description = desc.trim() || null;
    if (required !== field.required) set.required = required;
    if (TEXT_DEFAULT_KINDS.includes(field.type) && dflt.trim() !== defaultText) set.default = dflt.trim() || null;
    if (locked !== field.locked) set.locked = locked;
    if (person && notify !== notifiesOnAssign(field)) set.notifyOnAssign = notify;
    if (!Object.keys(set).length) return onDone();
    setBusy(true);
    setError(null);
    const out = await change([{ op: "update_field", objectType: defs.key, key: field.key, set }], { summary: `Changed ${field.name}'s settings`, quiet: true });
    setBusy(false);
    if (out.status === "error") return setError(out.error ?? "That didn't go through.");
    onDone();
  }

  return (
    <>
        <form className="sx-settings-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="sx-field-label">Name<input ref={nameInput} className="fx-input" value={name} maxLength={200}
            aria-required="true" aria-invalid={nameInvalid} aria-describedby={nameInvalid ? nameErrorId : undefined}
            onChange={(e) => { setName(e.target.value); setNameInvalid(false); }}
            autoFocus={focusName} onFocus={focusName ? (e) => e.currentTarget.select() : undefined} /></label>
          {nameInvalid && <p className="sx-labels-error" role="alert" id={nameErrorId}>Enter a column name before saving.</p>}
          <label className="sx-field-label">Description<textarea className="fx-input" rows={3} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What this column is for: shown on hover" /></label>
          {field.type === "changed_by" && <WatchFields defs={defs} watch={watch} onChange={setWatch} />}
          {(field.type === "time" || field.type === "world_clock") && <label className="sx-field-label">Clock
            <Select value={clock} onChange={(e) => setClock(e.target.value as typeof clock)}>
              <option value="24h">24 hours (14:30)</option><option value="12h">12 hours (2:30 pm)</option>
            </Select>
          </label>}
          {(field.type === "number" || calculated) && <>
            <label className="sx-field-label">Unit
              <input className="fx-input" value={unit} maxLength={12} placeholder="kg, %, hrs" onChange={(e) => { setUnit(e.target.value); setCurrency(""); }} />
            </label>
            {unit && <label className="sx-field-label">Position
              <Select value={position} onChange={(e) => setPosition(e.target.value as typeof position)}>
                <option value="suffix">After the number</option><option value="prefix">Before the number</option>
              </Select>
            </label>}
            {calculated && <>
              <label className="sx-field-label">Show as money
                <input className="fx-input" value={currency} placeholder="Currency code, e.g. GBP" maxLength={3}
                  onChange={(e) => { setCurrency(e.target.value.toUpperCase()); setUnit(""); }} />
              </label>
              <p className="sx-panel-note">This only changes the display. Use one currency for all amounts. No exchange rate is applied.</p>
            </>}
          </>}
          {!NEVER_REQUIRED.includes(field.type) && (
            <label className="sx-check-row"><input type="checkbox" className="sx-check" checked={required} onChange={(e) => setRequired(e.target.checked)} />Required: a record can't be saved without it</label>
          )}
          {TEXT_DEFAULT_KINDS.includes(field.type) && (
            <label className="sx-field-label">Default for new records<input className="fx-input" value={dflt} onChange={(e) => setDflt(e.target.value)} placeholder={field.type === "select" ? "An option's label" : "Empty"} /></label>
          )}
          {hasLabels && field.type !== "status" && (
            <label className="sx-check-row"><input type="checkbox" className="sx-check" checked={locked} onChange={(e) => setLocked(e.target.checked)} />Lock the options: nobody adds or changes them from a cell</label>
          )}
          {person && (
            <label className="sx-check-row"><input type="checkbox" className="sx-check" checked={notify} onChange={(e) => setNotify(e.target.checked)} />Notify people when they&apos;re assigned here</label>
          )}
          {error && <p className="sx-labels-error" role="alert">{error}</p>}
          <div className="sx-settings-foot">
            <button type="button" className="fx-btn fx-btn-ghost" onClick={onDone} disabled={busy}>Cancel</button>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={busy}>{busy ? "Saving…" : verb(instant.type, "Save")}</button>
          </div>
        </form>
        {hasLabels && labels && (
          <section className="sx-settings-labels" aria-label="Labels">
            <LabelEditor field={field} api={labels} onDone={() => {}} />
          </section>
        )}
    </>
  );
}
