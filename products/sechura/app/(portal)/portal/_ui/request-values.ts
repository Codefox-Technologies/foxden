import { plainNumber, readNumber } from "@/lib/core/fields/units";
import type { PortalFieldMeta } from "@/lib/portal/format";

export class RequestValueError extends Error {}

/** The form input a request field is posted as: `f_<field id>` (never a key the client could pick). */
export const inputName = (f: PortalFieldMeta) => `f_${f.id}`;

export function minorDigits(currency: string | undefined): number {
  try { return new Intl.NumberFormat("en-GB", { style: "currency", currency: currency ?? "GBP" }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}

/**
 * Reads the form's own fields only; everything else in the post is ignored. The command validates every value
 * again.
 */
export function toRequestValues(fields: PortalFieldMeta[], form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const name = inputName(f);
    const raw = form.get(name);
    const text = typeof raw === "string" ? raw.trim() : "";
    switch (f.type) {
      case "checkbox": out[f.key] = raw === "on" || raw === "true"; break;
      case "multi_select": case "tags": {
        const ids = form.getAll(name).filter((x): x is string => typeof x === "string" && !!x);
        if (ids.length) out[f.key] = ids;
        break;
      }
      case "number": case "percent": case "rating": case "duration":
        if (Number.isFinite(readNumber(text))) out[f.key] = readNumber(text);
        else if (text !== "") out[f.key] = text; // the command refuses it, naming the field
        break;
      case "currency":
        if (text !== "") {
          // Build the integer directly. A float can round a valid decimal across a minor unit.
          const digits = minorDigits(f.display.currency);
          const parts = /^(-?)([0-9]*)(?:[.]([0-9]*))?$/.exec(plainNumber(text));
          const fraction = (parts?.[3] ?? "").replace(/0+$/, "");
          if (!parts || (!parts[2] && !parts[3]) || fraction.length > digits)
            throw new RequestValueError(`Enter ${f.name} as a decimal amount with up to ${digits} decimal places.`);
          const minor = Number(parts[1] + (parts[2] || "0") + fraction.padEnd(digits, "0"));
          if (!Number.isSafeInteger(minor)) throw new RequestValueError(`${f.name} is too large.`);
          out[f.key] = minor;
        }
        break;
      case "datetime":
        if (text) out[f.key] = Number.isNaN(new Date(text).getTime()) ? text : new Date(text).toISOString();
        break;
      case "date_range": {
        const start = String(form.get(`${name}_start`) ?? "").trim();
        const end = String(form.get(`${name}_end`) ?? "").trim();
        if (start || end) out[f.key] = { start, end: end || start };
        break;
      }
      default:
        if (text) out[f.key] = text;
    }
  }
  return out;
}
