import { type FormDefinition, type Field } from "@codefoxai/pampas-core";
import { csvCell as sharedCsvCell } from "@codefox/shared/files/csv.ts";
import { ADDRESS_PARTS, answerText } from "@/lib/responses/answer-text";

export interface ExportRow {
  responseId: string;
  submittedAt: string | null;
  status: string;
  verifiedEmail: string | null;
  utm: Record<string, string>;
  durationMs: number | null;
  version: number;
  suspectedSpam: boolean;
  testMode: boolean;
  answers: Record<string, unknown>;
}

/**
 * Quotes every cell, and strips NUL and CR first (a CR can't smuggle a second
 * "row" of formula content past the quoting). The formula guard is the suite's
 * (`@codefox/shared/files/csv.ts`): a cell opening with `=`, `+`, `-`, `@` or
 * a tab gets a leading `'`, except a plain number such as an E.164 phone,
 * which holds no letter and so cannot call or reference anything.
 */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return sharedCsvCell(s.replace(/[\0\r]/g, ""), { quote: "always" });
}

const META = ["Submitted at", "Status", "Verified email", "UTM source", "UTM medium", "UTM campaign", "UTM term", "UTM content", "Duration (seconds)", "Version", "Suspected spam", "Test response", "Response ID"] as const;
/** A fill time under a second is no person filling a form in (an API or test submit): untimed, here, on Summary and on the response. */
export const MIN_TIMED_MS = 1_000;
const yesNo = (b: boolean) => (b ? "Yes" : "No");
const STATUS_WORDS: Record<string, string> = { submitted: "Submitted", edited: "Edited" };
const ADDRESS_WORDS: Record<(typeof ADDRESS_PARTS)[number], string> = { line1: "line 1", line2: "line 2", city: "city", region: "region", postal: "postal code", country: "country" };

function columnsFor(f: Field): string[] {
  if (f.type === "statement" || f.type === "section") return [];
  if (f.type === "matrix") return (f.rows ?? []).map((r) => `${f.key}.${r.id}`);
  if (f.type === "address") return ADDRESS_PARTS.map((p) => `${f.key}.${p}`);
  return [f.key];
}

// Core's piping token (packages/core/src/piping.ts), matched here to blank it rather than resolve it.
const PIPE_TOKEN = /@\{(?:field|var|hidden)\.[a-z][a-z0-9_]*(?:\|[^}]*)?\}/g;

/**
 * A question label as a column header (the CSV's and the Responses list's): a piped token reads "…",
 * never its fallback word, since a column holds every respondent's answer and the fallback only some.
 */
export function headerLabel(f: Pick<Field, "label" | "key">): string {
  return f.label.replace(PIPE_TOKEN, "…").trim() || f.key;
}

/** The question as a header, piping shown as "…" (`headerLabel`); one per column of `columnsFor`. */
function headersFor(f: Field): string[] {
  const text = headerLabel(f);
  if (f.type === "matrix") return (f.rows ?? []).map((r) => `${text}: ${r.label}`);
  if (f.type === "address") return ADDRESS_PARTS.map((p) => `${text}: ${ADDRESS_WORDS[p]}`);
  return columnsFor(f).map(() => text);
}

/** Question labels as headers; two columns reading the same get their key appended, so every header is unique. */
export function csvHeaders(fields: Field[]): string[] {
  const keys = fields.flatMap(columnsFor);
  const labels = fields.flatMap(headersFor);
  const seen = new Map<string, number>();
  for (const l of labels) seen.set(l, (seen.get(l) ?? 0) + 1);
  return labels.map((l, i) => (seen.get(l)! > 1 ? `${l} (${keys[i]})` : l));
}

function valuesFor(f: Field, v: unknown): unknown[] {
  if (f.type === "statement" || f.type === "section") return [];
  if (v === undefined || v === null) return columnsFor(f).map(() => "");
  switch (f.type) {
    // Choices read as the Responses list and the response page read them (answer-text.ts).
    case "multi_select":
    case "ranking":
    case "select":
    case "picture_choice":
    case "yes_no":
      return [answerText(f, v) ?? ""];
    case "matrix":
      return (f.rows ?? []).map((r) => {
        const c = (v as Record<string, string | string[]>)[r.id];
        return Array.isArray(c) ? c.map((x) => f.columns?.find((o) => o.id === x)?.label ?? x).join(";") : c ? (f.columns?.find((o) => o.id === c)?.label ?? c) : "";
      });
    case "address":
      return ADDRESS_PARTS.map((p) => (v as Record<string, string>)[p] ?? "");
    case "phone":
      return [typeof v === "object" ? (v as { e164: string }).e164 : v];
    case "file_upload":
      // A field retyped to file_upload in a later version still meets the older string answers.
      return [Array.isArray(v) ? v.join(";") : String(v)];
    // run.ts sets `url` (a signed download link, or "expired") as it does a file_upload cell's;
    // a bare file id means nothing in a sheet, so a row without one says only that it was signed.
    case "signature": {
      const url = (v as { url?: unknown }).url;
      return [typeof url === "string" ? url : "Signed"];
    }
    default:
      return [v];
  }
}

/**
 * Headers are the question labels (`csvHeaders`), in
 * `definition.fields`' current key order (spec §8: exports use the
 * current key order, not whatever order a response's own version had), and
 * `ExportRow.answers` is keyed by field id — matched by id, not key, so a
 * renamed label doesn't move a column. A since-removed field has a column
 * only when the caller passes it (run.ts appends those still holding answers).
 */
export function buildCsv(definition: Pick<FormDefinition, "fields">, rows: ExportRow[]): string {
  const fields = definition.fields as Field[];
  const header = [...csvHeaders(fields), ...META].map(csvCell).join(",");
  const lines = rows.map((r) =>
    [
      ...fields.flatMap((f) => valuesFor(f, r.answers[f.id])),
      r.submittedAt ?? "",
      STATUS_WORDS[r.status] ?? r.status,
      r.verifiedEmail ?? "",
      r.utm.utm_source ?? "",
      r.utm.utm_medium ?? "",
      r.utm.utm_campaign ?? "",
      r.utm.utm_term ?? "",
      r.utm.utm_content ?? "",
      r.durationMs !== null && r.durationMs >= MIN_TIMED_MS ? Math.round(r.durationMs / 1000) : "",
      r.version,
      yesNo(r.suspectedSpam),
      yesNo(r.testMode),
      r.responseId,
    ].map(csvCell).join(","),
  );
  return "\uFEFF" + [header, ...lines].join("\r\n") + "\r\n";
}

/** "contact-responses-2026-11-13.csv": the name every download of an export carries (UTC day of the request). */
export function exportFileName(formKey: string, requestedAt: Date): string {
  return `${formKey}-responses-${requestedAt.toISOString().slice(0, 10)}.csv`;
}
