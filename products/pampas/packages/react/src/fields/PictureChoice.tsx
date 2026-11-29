"use client";
import type { FieldProps } from "./types";

function isOtherValue(v: unknown): v is string {
  return typeof v === "string" && v.startsWith("other:");
}

export default function PictureChoiceField({ field, value, onChange, error, required, strings, id }: FieldProps) {
  const describedById = error ? `${id}-error` : field.hint ? `${id}-hint` : undefined;
  const opts = field.options ?? [];
  return (
    // A radiogroup of image cards: the shell's <span id="…-label"> names it (picture_choice
    // rides the isGroupField route), each card's visible label text names its radio, and the
    // image stays decorative (alt="") — its URL was policy-validated at definition write.
    <fieldset className="pf-picture-grid" role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={describedById}>
      {opts.map((o, i) => (
        <label key={o.id} className={`pf-picture-card${value === o.id ? " pf-picture-card--selected" : ""}`}>
          {o.imageUrl ? <img src={o.imageUrl} alt="" /> : (
            // no image yet: a quiet frame holds the card's shape, so the grid never looks half-built
            <span className="pf-picture-placeholder" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="M21 17l-5-5-9 8" /></svg>
            </span>
          )}
          <span className="pf-picture-option">
            <input type="radio" id={i === 0 ? id : undefined} name={field.id} checked={value === o.id}
              onChange={() => onChange(o.id)} aria-invalid={!!error} aria-required={required} />
            {o.label}
          </span>
        </label>
      ))}
      {field.allowOther && (
        <label className={`pf-picture-card${isOtherValue(value) ? " pf-picture-card--selected" : ""}`}>
          <span className="pf-picture-option">
            <input type="radio" id={opts.length === 0 ? id : undefined} name={field.id} checked={isOtherValue(value)}
              onChange={() => onChange("other:")} aria-invalid={!!error} aria-required={required} />
            {strings.other}
          </span>
        </label>
      )}
      {field.allowOther && isOtherValue(value) && (
        <input type="text" className="pf-input pf-input--other" aria-label={strings.other} placeholder={strings.otherPlaceholder}
          value={value.slice(6)} onChange={(e) => onChange(`other:${e.target.value}`)} />
      )}
    </fieldset>
  );
}
