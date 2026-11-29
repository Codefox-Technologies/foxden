"use client";
import type { FieldProps } from "./types";
import type { CSSProperties } from "react";

export function ScaleField({ field, value, onChange, error, required, id }: FieldProps) {
  const describedById = error ? `${id}-error` : field.hint ? `${id}-hint` : undefined;

  if (field.type === "date") {
    const str = typeof value === "string" ? value : "";
    return <input id={id} type="date" className="pf-input" aria-invalid={!!error} aria-required={required} aria-describedby={describedById}
      value={str} onChange={(e) => onChange(e.target.value)} />;
  }

  const min = field.scale?.min ?? (field.type === "rating" ? 1 : 0);
  const max = field.scale?.max ?? (field.type === "rating" ? 5 : 10);
  const labelId = `${id}-label`;
  const values: number[] = [];
  for (let n = min; n <= max; n++) values.push(n);

  const hasAnchors = !!(field.scale?.minLabel || field.scale?.maxLabel);
  return (
    <fieldset className="pf-scale-group" aria-labelledby={labelId} aria-describedby={describedById}>
      {/* --pf-scale-count: one equal column per step (styles.css), so a row never wraps unevenly */}
      <div className={`pf-scale pf-scale--${field.type}`} data-many={values.length > 6 || undefined} style={{ "--pf-scale-count": values.length } as CSSProperties}>
        {values.map((n, i) => (
          <label key={n} className="pf-choice pf-choice--scale">
            <input type="radio" id={i === 0 ? id : undefined} name={field.id} checked={value === n}
              onChange={() => onChange(n)} aria-invalid={!!error} aria-required={required} />
            {field.type === "rating" ? <svg className="pf-star" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3-4.6-4.4 6.3-.9z" strokeLinejoin="round" /></svg> : null}
            <span className={field.type === "rating" ? "pf-sr-only" : undefined}>{n}</span>
          </label>
        ))}
      </div>
      {hasAnchors && (
        <div className="pf-scale-anchors">
          <span className="pf-scale-label pf-scale-label--min">{field.scale?.minLabel}</span>
          <span className="pf-scale-label pf-scale-label--max">{field.scale?.maxLabel}</span>
        </div>
      )}
    </fieldset>
  );
}
