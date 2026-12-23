/** Rows are created through `findOrCreateCompany`, so name dedup is the same everywhere. */

import { eq } from "drizzle-orm";
import { normalizeCompanyName } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { companies } from "@/db/schema";
import { CsvImportError, MAX_IMPORT_ROWS, parseCsv, type RefusedRow } from "@/modules/capture/csv";
import { importColumns } from "@/modules/capture/record-csv";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { enforceRequired, RequiredFieldsError } from "@/modules/data-model/required";
import { findCompanyByNormalizedName } from "@/modules/contacts/repository";
import { findOrCreateCompany } from "@/modules/contacts/service";
import { cap } from "@/modules/integrations/lusha/capture-util";
import { enqueueJob } from "@/modules/jobs/service";
import { setCustomValues } from "@/modules/custom-fields/service";
import { builtinMapping, mapCustomHeaders, rowCustomValues, type CustomColumn, type CustomField } from "@/modules/custom-fields/values";

import { COMPANY_CSV_FIELD_LABELS, type CompanyCsvField } from "./csv-fields";

export type { CompanyCsvField };

export function guessCompanyMapping(headers: string[]): CompanyCsvField[] {
  return headers.map((raw) => {
    const h = raw.trim().toLowerCase();
    if (/^(name|company|société|societe|entreprise|org|organisation|organization)$/.test(h))
      return "name";
    if (/(web|site|url|domain)/.test(h)) return "website";
    if (/(phone|tel|tél|mobile)/.test(h)) return "phone";
    if (/(note|comment|description)/.test(h)) return "notes";
    return "skip";
  });
}

interface CompanyInput {
  name: string;
  website?: string;
  phone?: string;
  notes?: string;
}

/**
 * Must match `companyUpdateSchema`: nothing re-parses a row on the way in, so an over-long value would
 * break the company's own edit form.
 */
const FIELD_MAX: Record<Exclude<CompanyCsvField, "skip">, number> = {
  name: 200,
  website: 500,
  phone: 40,
  notes: 10_000,
};

function rowToCompanyInput(
  row: string[],
  mapping: CompanyCsvField[],
): CompanyInput | { error: string } {
  const get = (field: Exclude<CompanyCsvField, "skip">): string => {
    const idx = mapping.indexOf(field);
    return idx >= 0 ? (cap(row[idx], FIELD_MAX[field]) ?? "") : "";
  };
  const name = get("name");
  if (!name) return { error: "Missing name" };
  return {
    name,
    website: get("website") || undefined,
    phone: get("phone") || undefined,
    notes: get("notes") || undefined,
  };
}

export interface CompanyRowPreview {
  index: number;
  input: CompanyInput;
  problem: string | null;
  willMergeWith: { id: string; name: string } | null;
}

export async function previewCompanyImport(
  db: DbOrTx,
  rows: string[][],
  mapping: CompanyCsvField[],
): Promise<CompanyRowPreview[]> {
  const previews: CompanyRowPreview[] = [];
  for (let i = 0; i < rows.length; i++) {
    const parsed = rowToCompanyInput(rows[i]!, mapping);
    if ("error" in parsed) {
      previews.push({
        index: i,
        input: { name: rows[i]!.join(" ").slice(0, 60) },
        problem: parsed.error,
        willMergeWith: null,
      });
      continue;
    }
    const normalized = normalizeCompanyName(parsed.name);
    const existing = normalized ? await findCompanyByNormalizedName(db, normalized) : null;
    previews.push({
      index: i,
      input: parsed,
      problem: null,
      willMergeWith: existing ? { id: existing.id, name: existing.name } : null,
    });
  }
  return previews;
}

/**
 * `columns` may name custom fields (`cf:<key>`): a row whose value the field refuses is skipped, as the
 * review said.
 */
export async function commitCompanyImport(
  tx: DbOrTx,
  rows: string[][],
  columns: (CompanyCsvField | CustomColumn)[],
  fields: readonly CustomField[] = [],
  actorUserId: string | null = null,
): Promise<{ created: number; merged: number; skipped: number; refused: RefusedRow[] }> {
  const mapping = builtinMapping(columns);
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new CsvImportError(`Too many rows (max ${MAX_IMPORT_ROWS}).`);
  }
  let created = 0;
  let merged = 0;
  let skipped = 0;
  const refused: RefusedRow[] = [];
  for (const [i, row] of rows.entries()) {
    const parsed = rowToCompanyInput(row, mapping);
    const custom = rowCustomValues(row, columns, fields);
    if ("error" in parsed || "error" in custom) {
      skipped++;
      continue;
    }
    // A savepoint a row: one refused for a blank required field leaves nothing.
    try {
      if (await tx.transaction((sp) => importCompanyRow(sp, parsed, custom.values, actorUserId))) created++;
      else merged++;
    } catch (err) {
      if (!(err instanceof RequiredFieldsError)) throw err;
      refused.push({ row: i + 1, name: parsed.name, reason: err.message });
      skipped++;
    }
  }
  return { created, merged, skipped, refused };
}

async function importCompanyRow(
  tx: DbOrTx,
  parsed: CompanyInput,
  values: Record<string, unknown>,
  actorUserId: string | null,
): Promise<boolean> {
  const normalized = normalizeCompanyName(parsed.name);
  const existing = normalized ? await findCompanyByNormalizedName(tx, normalized) : null;

  if (existing) {
    await setCustomValues(tx, { entity: "company", recordId: existing.id, values, actorUserId, onlyBlank: true });
    // Fill blanks only: a re-import never overwrites existing data.
    const patch: Partial<typeof companies.$inferInsert> = {};
    if (parsed.website && !existing.website) patch.website = parsed.website;
    if (parsed.phone && !existing.phone) patch.phone = parsed.phone;
    if (parsed.notes && !existing.notes) patch.notes = parsed.notes;
    if (Object.keys(patch).length > 0) {
      await tx
        .update(companies)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(companies.id, existing.id));
    }
    // The company just gained a website; the worker decides whether the workspace wants its brand kit read.
    if (patch.website) await enqueueJob(tx, "company.brand_kit", { companyId: existing.id });
    // Only what the row filled is checked.
    await enforceRequired(tx, "company", existing.id, { ...patch, ...values });
    return false;
  }

  // findOrCreateCompany does not carry phone or notes, so patch those onto the fresh row.
  const id = await findOrCreateCompany(tx, parsed.name, { website: parsed.website ?? null });
  await setCustomValues(tx, { entity: "company", recordId: id, values, actorUserId });
  const patch: Partial<typeof companies.$inferInsert> = {};
  if (parsed.phone) patch.phone = parsed.phone;
  if (parsed.notes) patch.notes = parsed.notes;
  if (Object.keys(patch).length > 0) {
    await tx
      .update(companies)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(companies.id, id));
  }
  await enforceRequired(tx, "company", id);
  return true;
}

export async function importCompaniesCsv(
  tx: DbOrTx,
  text: string,
  actorUserId: string,
  opts: { mapping?: Readonly<Record<string, string>> | readonly string[] } = {},
) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvImportError("The CSV needs a header row and at least one data row.");
  const headers = rows[0]!;
  const fields = await activeCustomFields(tx, "company");
  const allowed = Object.keys(COMPANY_CSV_FIELD_LABELS) as CompanyCsvField[];
  const columns = importColumns(headers, mapCustomHeaders(headers, guessCompanyMapping(headers), fields), opts.mapping, allowed, fields);
  return commitCompanyImport(tx, rows.slice(1), columns, fields, actorUserId);
}
