import { formatDateTime } from "@codefox/shared/format";
import { isEmpty, type Field } from "@codefoxai/pampas-core";

/** Human-readable text for a stored answer value (option ids → labels). */
export function answerText(f: Field, v: unknown): string | null {
  if (isEmpty(v as never)) return null;
  // A yes/no answer is stored as a boolean; the respondent answered Yes or No, and every reader says the same.
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (f.options && typeof v === "string") return f.options.find((o) => o.id === v)?.label ?? (v.startsWith("other:") ? v.slice(6) : v);
  if (f.options && Array.isArray(v)) return v.map((x) => f.options!.find((o) => o.id === x)?.label ?? (typeof x === "string" && x.startsWith("other:") ? x.slice(6) : String(x))).join("; ");
  if (f.type === "signature" && typeof v === "object" && v !== null) return signatureText(v as Record<string, unknown>);
  if (f.type === "matrix" && typeof v === "object" && v !== null && !Array.isArray(v)) return matrixText(f, v as Record<string, unknown>);
  if (f.type === "address" && typeof v === "object" && v !== null && !Array.isArray(v)) return addressText(v as Record<string, unknown>);
  if (typeof v === "object" && v !== null) { const o = v as Record<string, unknown>; if (typeof o.e164 === "string") return o.e164; return Object.values(o).filter(Boolean).map(String).join(", "); }
  return String(v);
}

/**
 * { row1: "col2", row2: ["col1", "col3"] } reads "Speed: Good; Price: Fair, Poor", in the form's row order.
 * An id the form no longer carries reads as itself, so nothing answered is dropped.
 */
function matrixText(f: Field, o: Record<string, unknown>): string {
  const rows = f.rows ?? [];
  const col = (id: unknown) => f.columns?.find((c) => c.id === id)?.label ?? String(id);
  const rowIds = [...rows.map((r) => r.id), ...Object.keys(o).filter((k) => !rows.some((r) => r.id === k))];
  return rowIds
    .filter((id) => !isEmpty(o[id] as never))
    .map((id) => {
      const cell = o[id];
      const text = Array.isArray(cell) ? cell.map(col).join(", ") : col(cell);
      return `${rows.find((r) => r.id === id)?.label ?? id}: ${text}`;
    })
    .join("; ");
}

/** The order an address is written in (and the CSV's columns): street lines, city, region, postal code, country. */
export const ADDRESS_PARTS = ["line1", "line2", "city", "region", "postal", "country"] as const;

/** An address in natural order, whatever order its keys were stored in (jsonb orders keys by length, so city came first). */
function addressText(o: Record<string, unknown>): string {
  return ADDRESS_PARTS.map((p) => o[p]).filter((x): x is string => typeof x === "string" && x.trim() !== "").join(", ");
}

/**
 * { fileId, signedAt, mode, typedName? } → "Signed 3 Sept 2026, 10:04 UTC (typed as “Ada”)".
 * The time is the suite's one format (`formatDateTime`), in UTC and labelled: this text
 * is stored and read in CSVs and mails, where no reader's zone is known.
 * The mode is the evidence a reviewer wants (a drawn mark, a name set in a
 * script face, a photograph of paper); the file id is the CSV's business.
 */
function signatureText(o: Record<string, unknown>): string {
  const when = typeof o.signedAt === "string" && !Number.isNaN(Date.parse(o.signedAt))
    ? `Signed ${formatDateTime(o.signedAt, { timeZone: "UTC" })} UTC`
    : "Signed";
  const how = o.mode === "type" ? (typeof o.typedName === "string" && o.typedName ? `typed as \u201c${o.typedName}\u201d` : "typed")
    : o.mode === "upload" ? "photographed"
    : o.mode === "draw" ? "drawn"
    : null;
  return how ? `${when} (${how})` : when;
}
