"use client";

import { useState } from "react";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import "./watch.css";

/**
 * Both controls are drawn and the stylesheet hides one: a segment cuts a long label below 640 px. They
 * share one value, so the form posts the same answer whichever was used (the action reads the first).
 */
export function OneOf({
  label,
  name,
  options,
  value,
  defaultValue,
  onValueChange,
  hint,
}: {
  label: string;
  name: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  hint?: string;
}) {
  const [own, setOwn] = useState(defaultValue ?? options[0]?.value ?? "");
  const now = value ?? own;
  const pick = (v: string) => {
    setOwn(v);
    onValueChange?.(v);
  };
  return (
    <div className="growth-oneof">
      <div className="growth-oneof-wide">
        <Field label={label} hint={hint}>
          <Segmented label={label} name={name} value={now} onValueChange={pick} options={options.map((o) => ({ value: o.value, label: o.label }))} />
        </Field>
      </div>
      <div className="growth-oneof-narrow">
        <RadioGroup legend={label} hint={hint} name={name} value={now} onValueChange={(v) => pick(String(v))} options={options.map((o) => ({ value: o.value, label: o.label }))} />
      </div>
    </div>
  );
}
