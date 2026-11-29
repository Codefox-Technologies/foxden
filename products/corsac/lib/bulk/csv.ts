/**
 * Bulk send, the pure half: reading a CSV and checking rows against a
 * template. No database and no I/O, so every rule is a unit test.
 *
 * Everything is validated before anything is sent. A row is either clean or
 * carries its reasons; the caller sends nothing until every row is clean (the
 * batch is all-or-nothing at confirm, never "send the good ones and hope").
 *
 * The CSV and the JSON API converge on one row shape (`BulkRow`, the same
 * bindings and prefill a single create-from-template takes), so a row means
 * the same thing whichever way it arrived.
 */

import { parseCsv as parseSharedCsv } from "@codefox/shared/files/csv.ts";

export const BULK_MAX_ROWS = 500;

/** What a template offers a bulk row, read from its placeholders and fields. */
export interface BulkTemplateShape {
  roles: { roleName: string; role: string }[];
  /** Text and checkbox fields only: the ones create-from-template can prefill. */
  prefillable: { fieldId: string; label: string | null; type: "text" | "checkbox" }[];
}

export interface BulkRow {
  title?: string;
  bindings: { roleName: string; name: string; email: string }[];
  /** Keyed by the TEMPLATE's field ids, as create-from-template takes it. */
  prefill?: Record<string, { value: string; readOnly?: boolean }>;
}

export interface PreviewRow {
  /** 1-based position among the data rows, as a person counts them. */
  row: number;
  /** The cell text by column header, for the preview table. */
  cells: Record<string, string>;
  errors: string[];
  /** Present only when the row has no errors. */
  bulkRow?: BulkRow;
}

export interface BulkPreview {
  /** The columns the file is expected to carry, in order, for the table head. */
  columns: string[];
  rows: PreviewRow[];
  /** Problems with the file as a whole (missing column, too many rows). */
  fileErrors: string[];
  /** True only when there is at least one row and nothing anywhere is wrong. */
  ok: boolean;
}

// The same rule the API's zod schema applies (`z.string().email()`), kept as a
// literal here so this module needs no zod and the two cannot disagree on
// what a plain address is: one @, a dotted domain, no spaces.
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export function isEmail(value: string): boolean {
  return EMAIL.test(value);
}

const CHECKED = new Set(["checked", "true", "yes", "y", "x", "1"]);

/** Header comparison ignores case and runs of whitespace. */
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * RFC 4180 reader, the suite's (`@codefox/shared/files/csv.ts`): quoted fields
 * with doubled quotes, commas and newlines inside quotes, CRLF or LF, a leading
 * BOM. Fully blank lines are dropped. A semicolon-separated file is not guessed
 * at; the header check reports it.
 */
export function parseCsv(text: string): string[][] {
  return parseSharedCsv(text, { delimiter: "," });
}

/** The headers a template expects, in the order the preview draws them. */
export function expectedColumns(shape: BulkTemplateShape): {
  roleColumns: { roleName: string; name: string; email: string }[];
  prefillColumns: { header: string; label: string }[];
} {
  const roleColumns = shape.roles.map((r) => ({
    roleName: r.roleName,
    name: `${r.roleName} name`,
    email: `${r.roleName} email`,
  }));
  const labels: string[] = [];
  for (const f of shape.prefillable) {
    const label = f.label?.trim();
    if (label && !labels.some((l) => norm(l) === norm(label))) labels.push(label);
  }
  return { roleColumns, prefillColumns: labels.map((label) => ({ header: `Prefill: ${label}`, label })) };
}

/**
 * The checks every row gets, whichever way it arrived. Returns the reasons it
 * cannot be sent; `seen` carries the duplicate check across the rows of one
 * batch (the second and later copies are the ones flagged).
 */
export function rowErrors(shape: BulkTemplateShape, row: BulkRow, seen: Set<string>): string[] {
  const errors: string[] = [];
  const byRole = new Map<string, BulkRow["bindings"][number]>();
  for (const b of row.bindings) {
    if (byRole.has(b.roleName)) errors.push(`Role "${b.roleName}" appears more than once`);
    byRole.set(b.roleName, b);
  }
  const known = new Set(shape.roles.map((r) => r.roleName));
  for (const roleName of byRole.keys())
    if (!known.has(roleName)) errors.push(`The template has no role "${roleName}"`);
  const emails: string[] = [];
  for (const r of shape.roles) {
    const b = byRole.get(r.roleName);
    const name = b?.name.trim() ?? "";
    const email = b?.email.trim() ?? "";
    if (!name) errors.push(`Missing ${r.roleName} name`);
    if (!email) errors.push(`Missing ${r.roleName} email`);
    else if (!isEmail(email)) errors.push(`${r.roleName} email "${email}" is not an email address`);
    emails.push(email.toLowerCase());
  }
  const fieldById = new Map(shape.prefillable.map((f) => [f.fieldId, f]));
  for (const [fieldId, p] of Object.entries(row.prefill ?? {})) {
    const f = fieldById.get(fieldId);
    if (!f) errors.push(`Field ${fieldId} cannot be prefilled (text and checkbox fields only)`);
    else if (f.type === "checkbox" && p.value !== "checked")
      errors.push(`Checkbox prefill for ${fieldId} must be "checked"`);
    else if (!p.value) errors.push(`Prefill for ${fieldId} is empty`);
  }
  if (errors.length === 0) {
    // Same people on the same title is the same document sent twice.
    const key = JSON.stringify([row.title ?? "", ...emails]);
    if (seen.has(key)) errors.push("Duplicate of an earlier row");
    seen.add(key);
  }
  return errors;
}

/** Validates JSON rows (the API and MCP path). One entry of errors per row. */
export function validateRows(
  shape: BulkTemplateShape,
  rows: BulkRow[],
): { row: number; errors: string[] }[] {
  const seen = new Set<string>();
  const out: { row: number; errors: string[] }[] = [];
  rows.forEach((r, i) => {
    const errors = rowErrors(shape, r, seen);
    if (errors.length > 0) out.push({ row: i + 1, errors });
  });
  return out;
}

/**
 * Reads a pasted or uploaded CSV against a template: one column per role
 * ("Client name", "Client email"), optional "Prefill: <field label>" columns,
 * optional "Title". Unknown columns are an error rather than ignored: a typo
 * in "Client e-mail" would otherwise read as a missing email on every row, or
 * worse, silently drop a prefill the sender thinks went out.
 */
export function previewCsv(shape: BulkTemplateShape, text: string): BulkPreview {
  const { roleColumns, prefillColumns } = expectedColumns(shape);
  const columns = [
    "Title",
    ...roleColumns.flatMap((c) => [c.name, c.email]),
    ...prefillColumns.map((c) => c.header),
  ];
  const fileErrors: string[] = [];
  const parsed = parseCsv(text);
  if (parsed.length === 0) {
    return { columns, rows: [], fileErrors: ["The file is empty"], ok: false };
  }
  const [header, ...data] = parsed;
  const index = new Map<string, number>();
  header.forEach((h, i) => {
    const key = norm(h);
    if (index.has(key)) fileErrors.push(`Column "${h.trim()}" appears more than once`);
    else index.set(key, i);
  });
  const wanted = new Set(columns.map(norm));
  for (const h of header)
    if (h.trim() && !wanted.has(norm(h))) fileErrors.push(`Unknown column "${h.trim()}"`);
  for (const c of roleColumns) {
    if (!index.has(norm(c.name))) fileErrors.push(`Missing column "${c.name}"`);
    if (!index.has(norm(c.email))) fileErrors.push(`Missing column "${c.email}"`);
  }
  if (data.length === 0) fileErrors.push("The file has a header but no rows");
  if (data.length > BULK_MAX_ROWS)
    fileErrors.push(`A batch is at most ${BULK_MAX_ROWS} rows; this file has ${data.length}`);
  if (fileErrors.length > 0 || data.length > BULK_MAX_ROWS)
    return { columns, rows: [], fileErrors, ok: false };

  const cell = (r: string[], header: string): string => {
    const i = index.get(norm(header));
    return i === undefined ? "" : (r[i] ?? "").trim();
  };
  const seen = new Set<string>();
  const rows: PreviewRow[] = data.map((r, n) => {
    const cells: Record<string, string> = {};
    for (const c of columns) if (index.has(norm(c))) cells[c] = cell(r, c);
    const extra: string[] = [];
    if (r.length > header.length) extra.push("More cells than the header has columns");

    const bulkRow: BulkRow = {
      ...(cells["Title"] ? { title: cells["Title"] } : {}),
      bindings: roleColumns.map((c) => ({
        roleName: c.roleName,
        name: cells[c.name] ?? "",
        email: cells[c.email] ?? "",
      })),
    };
    const prefill: NonNullable<BulkRow["prefill"]> = {};
    for (const pc of prefillColumns) {
      const raw = cells[pc.header] ?? "";
      if (!raw) continue;
      for (const f of shape.prefillable) {
        if (!f.label || norm(f.label) !== norm(pc.label)) continue;
        if (f.type === "checkbox") {
          if (CHECKED.has(raw.toLowerCase())) prefill[f.fieldId] = { value: "checked" };
          else extra.push(`${pc.header} must be "checked" or blank`);
        } else prefill[f.fieldId] = { value: raw };
      }
    }
    if (Object.keys(prefill).length > 0) bulkRow.prefill = prefill;

    const errors = [...extra, ...rowErrors(shape, bulkRow, seen)];
    return { row: n + 1, cells, errors, ...(errors.length === 0 ? { bulkRow } : {}) };
  });
  const ok = rows.length > 0 && rows.every((r) => r.errors.length === 0);
  return { columns, rows, fileErrors, ok };
}
