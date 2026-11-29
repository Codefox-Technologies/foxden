"use client";
import type { FieldProps } from "./types";

type AddressPart = "line1" | "line2" | "city" | "region" | "postal" | "country";
type AddressRecord = Partial<Record<AddressPart, string>>;

// The §5 value shape, one row per part: WHATWG autocomplete token + Strings label key.
// line1/line2 span the grid; the four locality parts pair up two per row.
const PARTS: ReadonlyArray<{ part: AddressPart; autocomplete: string; label: "addressLine1" | "addressLine2" | "addressCity" | "addressRegion" | "addressPostal" | "addressCountry"; wide?: boolean }> = [
  { part: "line1", autocomplete: "address-line1", label: "addressLine1", wide: true },
  { part: "line2", autocomplete: "address-line2", label: "addressLine2", wide: true },
  { part: "city", autocomplete: "address-level2", label: "addressCity" },
  { part: "region", autocomplete: "address-level1", label: "addressRegion" },
  { part: "postal", autocomplete: "postal-code", label: "addressPostal" },
  { part: "country", autocomplete: "country-name", label: "addressCountry" },
];

function asRecord(value: FieldProps["value"]): AddressRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as AddressRecord : {};
}

export default function AddressField({ field, value, onChange, error, strings, id }: FieldProps) {
  const record = asRecord(value);
  const describedById = error ? `${id}-error` : field.hint ? `${id}-hint` : undefined;
  // Partial records are held as typed — completeness is the core validator's call at
  // validation time, so the widget only maintains the shape and never blocks input.
  // A part cleared back to "" drops its key, so an all-cleared address reads as empty again.
  const setPart = (part: AddressPart, text: string) => {
    const next = { ...record };
    if (text === "") delete next[part]; else next[part] = text;
    onChange(next);
  };
  return (
    <fieldset className="pf-address" aria-describedby={describedById}>
      {PARTS.map(({ part, autocomplete, label, wide }, i) => {
        const partId = i === 0 ? id : `${id}-${part}`; // line1 wears the shell id — error focus targets it
        return (
          <div key={part} className={`pf-address-part${wide ? " pf-address-part--wide" : ""}`}>
            <label className="pf-address-label" htmlFor={partId}>{strings[label]}{part === "line2" && <span className="pf-optional"> {strings.optional}</span>}</label>
            {/* the error is the address's as a whole (any part answers it), so only line 1, where focus lands, wears it */}
            <input id={partId} className="pf-input" type="text" autoComplete={autocomplete} aria-invalid={!!error && i === 0}
              value={record[part] ?? ""} onChange={(e) => setPart(part, e.target.value)} />
          </div>
        );
      })}
    </fieldset>
  );
}
