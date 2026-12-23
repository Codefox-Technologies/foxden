import { withUnit } from "@/lib/core/fields/units";
import type { FieldDef } from "@/lib/core/types";

// One formatter per currency: building one per cell was a measurable share of board paint.
const moneyFormats = new Map<string, Intl.NumberFormat>();
function moneyFormat(code: string): Intl.NumberFormat {
  let f = moneyFormats.get(code);
  if (!f) {
    f = new Intl.NumberFormat("en-GB", { style: "currency", currency: code }); // throws on a bad code: never cached
    moneyFormats.set(code, f);
  }
  return f;
}

/** Digits after the point for an ISO 4217 code (GBP 2, JPY 0). Currency values are integer minor units. */
export function currencyDigits(code: string): number {
  try {
    return moneyFormat(code).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

export function formatMoney(minor: number, code: string): string {
  try {
    const f = moneyFormat(code);
    return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
  } catch {
    return String(minor);
  }
}

export function formatNumber(f: FieldDef, v: number, precision = 2): string {
  if (f.options.resultType === "number" && f.options.currency) return moneyFormat(f.options.currency).format(v);
  return withUnit(v.toLocaleString("en-GB", { maximumFractionDigits: f.options.decimals ?? precision }), f.options.unit);
}

const NOT_INLINE: readonly FieldDef["type"][] = ["link", "dependency", "file", "signature", "button", "time_tracking", "formula", "lookup", "rollup", "ai", "changed_by"];
export const isInlineEditable = (f: FieldDef) => !NOT_INLINE.includes(f.type) && !f.conversionId && !f.archivedAt && !f.readOnly;
