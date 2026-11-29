"use client";
import type { FieldProps } from "./types";

function describedBy(id: string, error: string | undefined, hint: string | undefined): string | undefined {
  return error ? `${id}-error` : hint ? `${id}-hint` : undefined;
}

function isOtherValue(v: unknown): v is string {
  return typeof v === "string" && v.startsWith("other:");
}

/** The focus layout's letter hotkey, shown as a keycap (CSS decides where it appears). */
function KeyHint({ index }: { index: number }) {
  if (index > 25) return null;
  return <span className="pf-choice-key" aria-hidden="true">{String.fromCharCode(65 + index)}</span>;
}

export function ChoiceField({ field, value, onChange, error, required, strings, id }: FieldProps) {
  const describedById = describedBy(id, error, field.hint);
  const labelId = `${id}-label`;

  if (field.type === "yes_no") {
    const options: Array<{ v: boolean; label: string }> = [
      { v: true, label: strings.yes },
      { v: false, label: strings.no },
    ];
    return (
      <fieldset className="pf-choice-group" aria-labelledby={labelId} aria-describedby={describedById}>
        {options.map((o, i) => (
          <label key={String(o.v)} className="pf-choice">
            <input type="radio" id={i === 0 ? id : undefined} name={field.id} checked={value === o.v}
              onChange={() => onChange(o.v)} aria-invalid={!!error} aria-required={required} />
            <span className="pf-choice-text">{o.label}</span>
            <KeyHint index={i} />
          </label>
        ))}
      </fieldset>
    );
  }

  if (field.type === "select") {
    const opts = field.options ?? [];
    if (field.layout.dropdown) {
      const selectValue = isOtherValue(value) ? "__other__" : typeof value === "string" ? value : "";
      return (
        <>
          <select id={id} name={field.id} className="pf-input" aria-invalid={!!error} aria-required={required} aria-describedby={describedById}
            value={selectValue}
            onChange={(e) => onChange(e.target.value === "__other__" ? "other:" : e.target.value)}>
            <option value="" />
            {opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            {field.allowOther && <option value="__other__">{strings.other}</option>}
          </select>
          {field.allowOther && isOtherValue(value) && (
            <input type="text" className="pf-input pf-input--other" aria-label={strings.other} placeholder={strings.otherPlaceholder}
              value={value.slice(6)} onChange={(e) => onChange(`other:${e.target.value}`)} />
          )}
        </>
      );
    }
    return (
      <fieldset className="pf-choice-group" aria-labelledby={labelId} aria-describedby={describedById}>
        {opts.map((o, i) => (
          <label key={o.id} className="pf-choice">
            <input type="radio" id={i === 0 ? id : undefined} name={field.id} checked={value === o.id}
              onChange={() => onChange(o.id)} aria-invalid={!!error} aria-required={required} />
            <span className="pf-choice-text">{o.label}</span>
            <KeyHint index={i} />
          </label>
        ))}
        {field.allowOther && (
          <label className="pf-choice">
            <input type="radio" id={opts.length === 0 ? id : undefined} name={field.id} checked={isOtherValue(value)}
              onChange={() => onChange("other:")} aria-invalid={!!error} aria-required={required} />
            <span className="pf-choice-text">{strings.other}</span>
          </label>
        )}
        {field.allowOther && isOtherValue(value) && (
          <input type="text" className="pf-input pf-input--other" aria-label={strings.other} placeholder={strings.otherPlaceholder}
            value={value.slice(6)} onChange={(e) => onChange(`other:${e.target.value}`)} />
        )}
      </fieldset>
    );
  }

  // multi_select
  const opts = field.options ?? [];
  const selected = Array.isArray(value) ? value : [];
  return (
    <fieldset className="pf-choice-group" aria-labelledby={labelId} aria-describedby={describedById}>
      {opts.map((o, i) => (
        <label key={o.id} className="pf-choice">
          <input type="checkbox" id={i === 0 ? id : undefined} name={field.id} checked={selected.includes(o.id)}
            onChange={(e) => onChange(e.target.checked ? [...selected, o.id] : selected.filter((x) => x !== o.id))}
            aria-invalid={!!error} aria-required={required} />
          <span className="pf-choice-text">{o.label}</span>
          <KeyHint index={i} />
        </label>
      ))}
    </fieldset>
  );
}
