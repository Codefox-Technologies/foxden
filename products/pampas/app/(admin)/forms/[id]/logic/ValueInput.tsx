"use client";

import {
  sourceFamily,
  type FormDefinition,
  type Operator,
  type Option,
} from "@codefoxai/pampas-core";
import { Input } from "@/components/ui/input";
import { Label, Select } from "@/packages/brand/react/controls";

function sourceOptions(def: FormDefinition, source: string): Option[] {
  if (!source.startsWith("field:")) return [];
  const field = def.fields.find((item) => item.id === source.slice("field:".length));
  return field?.options ?? [];
}

/**
 * Typed value editor for one condition. Commits what the engine compares:
 * option IDS for choice sources (single id for `is`/`is_not`/`includes`,
 * id arrays for `includes_any`/`includes_all`), booleans for yes_no,
 * numbers via `Number()`, dates as `YYYY-MM-DD` strings.
 */
export function ValueInput({
  def,
  source,
  operator,
  value,
  onCommit,
}: {
  def: FormDefinition;
  source: string;
  operator: Operator;
  value: unknown;
  onCommit: (value: unknown) => void;
}) {
  const family = sourceFamily(def, source);

  if (family === "text") {
    const current = typeof value === "string" ? value : "";
    return (
      <Input
        key={`text:${current}`}
        aria-label="Value"
        defaultValue={current}
        onBlur={(event) => {
          const next = event.currentTarget.value;
          if (next !== current) onCommit(next);
        }}
      />
    );
  }

  if (family === "numeric") {
    const current = typeof value === "number" ? value : undefined;
    return (
      <Input
        key={`numeric:${current ?? ""}`}
        type="number"
        inputMode="decimal"
        aria-label="Value"
        defaultValue={current ?? ""}
        onBlur={(event) => {
          const raw = event.currentTarget.value.trim();
          if (raw === "") return;
          const next = Number(raw);
          if (Number.isNaN(next) || next === current) return;
          onCommit(next);
        }}
      />
    );
  }

  if (family === "date") {
    const current = typeof value === "string" ? value : "";
    return (
      <Input
        key={`date:${current}`}
        type="date"
        aria-label="Value"
        defaultValue={current}
        onBlur={(event) => {
          const next = event.currentTarget.value;
          if (next === "" || next === current) return;
          onCommit(next);
        }}
      />
    );
  }

  if (family === "bool") {
    const current = value === true ? "yes" : value === false ? "no" : "";
    return (
      <Select
        aria-label="Value"
        value={current}
        onChange={(event) => {
          if (event.currentTarget.value) onCommit(event.currentTarget.value === "yes");
        }}
      >
        {current === "" ? <option value="">Choose…</option> : null}
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </Select>
    );
  }

  const options = sourceOptions(def, source);

  if (family === "single" || (family === "multi" && operator === "includes")) {
    const current = typeof value === "string" ? value : "";
    return (
      <Select
        aria-label="Value"
        value={current}
        onChange={(event) => {
          if (event.currentTarget.value) onCommit(event.currentTarget.value);
        }}
      >
        {current === "" ? <option value="">Choose…</option> : null}
        {options.map((option) => (
          <option key={option.id} value={option.id}>{option.label}</option>
        ))}
      </Select>
    );
  }

  if (family === "multi") {
    const current = Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
    return (
      <div role="group" aria-label="Values" className="flex flex-wrap gap-x-3 gap-y-1.5">
        {options.map((option) => (
          <Label key={option.id} className="flex items-center gap-1.5 font-normal">
            <input
              type="checkbox"
              checked={current.includes(option.id)}
              className="size-4 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              onChange={(event) =>
                onCommit(
                  event.currentTarget.checked
                    ? options
                        .filter((item) => item.id === option.id || current.includes(item.id))
                        .map((item) => item.id)
                    : current.filter((id) => id !== option.id),
                )
              }
            />
            {option.label}
          </Label>
        ))}
      </div>
    );
  }

  // "other" family and unresolved sources take no comparison value.
  return null;
}
