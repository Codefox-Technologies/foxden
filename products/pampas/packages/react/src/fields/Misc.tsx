"use client";
import type { FieldProps } from "./types";

export function StatementField({ field }: FieldProps) {
  return (
    <div className="pf-statement">
      <h2 className="pf-statement-title">{field.label}</h2>
      {field.hint && <p className="pf-statement-text">{field.hint}</p>}
    </div>
  );
}

export function SectionField({ field }: FieldProps) {
  return <h2 className="pf-section">{field.label}</h2>;
}
