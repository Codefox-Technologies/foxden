import { parseCsv as parseSharedCsv, unguardCsvFormula } from "@codefox/shared/files/csv.ts";
import { normalizeEmail, normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { asDuplicate, type SkippedDuplicate } from "@/modules/contacts/dedup";
import { findByNormalizedIdentity } from "@/modules/contacts/repository";
import { createOrMergeContact } from "@/modules/contacts/service";
import type { ContactInput } from "@/modules/contacts/validation";
import { cap } from "@/modules/integrations/lusha/capture-util";
import { setCustomValues } from "@/modules/custom-fields/service";
import { enforceRequired, RequiredFieldsError } from "@/modules/data-model/required";
import { builtinMapping, rowCustomValues, type CustomColumn, type CustomField } from "@/modules/custom-fields/values";

/**
 * CSV import for the sales agents' prospect lists: parse → map columns
 * → dedup preview → commit. Parser handles quoted fields and both
 * comma and semicolon delimiters (French spreadsheets export ";").
 */

/** Byte cap on raw CSV text — mirrors the 2 MB upload limit so the
 * server-action paths (remap/commit) that take raw text can't be handed
 * an oversized string that OOMs the parser. */
export const MAX_CSV_BYTES = 2 * 1024 * 1024;
/** Row cap on a single import so one call can't run millions of
 * createOrMergeContact writes inside one transaction. */
export const MAX_IMPORT_ROWS = 10_000;

/** A refusal of a whole file, written for the person importing: the screen shows it and MCP passes it through (mcp/errors.ts). */
export class CsvImportError extends Error {}

/**
 * The uploaded file behind every CSV import, read and parsed — or the reason it
 * cannot be. Six server actions did this by hand in three dialects: the three
 * one-step importers never checked the size before reading the whole file into
 * memory, and the three wizards never caught a parse failure. Every importer
 * now gets both.
 */
export async function readCsvUpload(
  formData: FormData,
): Promise<{ text: string; rows: string[][] } | { error: string }> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a CSV file." };
  if (file.size > MAX_CSV_BYTES) return { error: "File too large (max 2 MB)." };
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { error: "Could not read the file." };
  }
  let rows: string[][];
  try {
    rows = parseCsv(text);
  } catch (e) {
    return { error: e instanceof Error && e.message ? e.message : "Could not parse the CSV." };
  }
  if (rows.length < 2) return { error: "CSV needs a header row and at least one data row." };
  return { text, rows };
}

/**
 * Every import in the app parses here (contacts, leads, companies, partners,
 * partner leads, the catalogue), through the suite's one reader
 * (`@codefox/shared/files/csv.ts`): comma or semicolon by the first line,
 * since French spreadsheets export ";", and a stray quote mid-cell is a literal
 * (one inch mark once swallowed 600 rows of a 700-row import). Then each cell
 * loses the formula guard a Fennec export wrote, so an export re-imported into
 * Fennec (how the partner and PPL lists are actually edited) does not grow an
 * apostrophe on `- follow up` or `@Home` with every round trip; a value that
 * genuinely begins with an apostrophe (`'tis`) is left alone.
 */
export function parseCsv(text: string): string[][] {
  if (text.length > MAX_CSV_BYTES) {
    throw new Error("CSV too large (max 2 MB).");
  }
  return parseSharedCsv(text, { delimiter: "auto" }).map((r) => r.map(unguardCsvFormula));
}

import { CSV_FIELD_LABELS, type CsvField } from "./csv-fields";

export { CSV_FIELD_LABELS, type CsvField };

/** Guess a column mapping from header names (en + fr).
 * Order matters: LinkedIn / job-title / HQ / direct-phone are tested before
 * the broad phone + email checks so "HQ Phone" and "Direct Line" don't all
 * collapse onto the single mobile `phone` slot (they used to be dropped).
 * Likewise company-size is tested before the broad `company` check so
 * "Company size" doesn't collapse onto the company-name slot. */
export function guessMapping(headers: string[]): CsvField[] {
  return headers.map((raw) => {
    const h = raw.trim().toLowerCase();
    if (/^(first[_ ]?name|prénom|prenom)$/.test(h)) return "firstName";
    if (/^(last[_ ]?name|nom|surname)$/.test(h)) return "lastName";
    if (/^(name|full[_ ]?name|nom complet|contact)$/.test(h)) return "fullName";
    if (/linked[_ ]?in/.test(h)) return "linkedinUrl";
    // Before every phone test: a provider export says "Mobile DNC" or "Phone 1 DNC".
    if (/(^|[^a-z])dnc([^a-z]|$)|do[_ -]?not[_ -]?call/.test(h)) return "doNotCall";
    if (/(job[_ ]?title|^title$|^position$|poste|fonction)/.test(h)) return "jobTitle";
    if (/mail/.test(h)) return "email";
    if (/(hq|head[_ ]?office|switchboard)/.test(h)) return "hqPhone";
    if (/direct/.test(h) && /(phone|tel|tél|line|dial|mobile|number)/.test(h)) return "directPhone";
    if (/(phone|tel|tél|mobile)/.test(h)) return "phone";
    if (/(company[_ ]?size|head[_ ]?count|employees|team[_ ]?size|taille|effectif)/.test(h))
      return "companySize";
    if (/(lead[_ ]?source|^source$|provenance)/.test(h)) return "leadSource";
    if (/(vertical|industry|secteur|sector)/.test(h)) return "vertical";
    // region/location/country/geo are unambiguous region words; area/zone match
    // broadly, so exclude the common non-region headers they'd swallow otherwise
    // ("Time Zone", "Area Code" — the latter is phone metadata, not a region).
    if (/(region|location|country|pays|geo)/.test(h)) return "location";
    if (/(area|zone)/.test(h) && !/(time|code)/.test(h)) return "location";
    if (/(company|société|societe|entreprise|org)/.test(h)) return "companyName";
    if (/(note|comment|message)/.test(h)) return "notes";
    return "skip";
  });
}

/**
 * How long an imported cell may be, per field — the same maxima the schemas on
 * the EDIT path enforce (`contactUpdateSchema`, and `update_lead` for the lead's
 * free-text qualification columns).
 *
 * Nothing re-parses a row on the way in: `createOrMergeContact` and
 * `createInboundLead` take the object these mappers build as-is. So a 180-character
 * job title off a prospecting export imported fine and then bricked the record —
 * the edit form does parse, `contactUpdateSchema`'s `.max(120)` rejected the value
 * the form had pre-filled itself with, naming no field, and the row could only be
 * fixed in SQL. Same story for company, location and notes.
 *
 * Truncating rather than refusing the row is deliberate: a real lead is not worth
 * losing over a long job title. `fullName` is split into two 120-cap halves, hence
 * its own cap.
 */
const FIELD_MAX: Record<Exclude<CsvField, "skip">, number> = {
  firstName: 120,
  lastName: 120,
  fullName: 240,
  email: 200,
  phone: 40,
  hqPhone: 40,
  directPhone: 40,
  jobTitle: 120,
  linkedinUrl: 300,
  companyName: 200,
  leadSource: 120,
  vertical: 120,
  companySize: 60,
  location: 200,
  notes: 10_000,
  doNotCall: 20,
};

/** A Do-not-call cell that says yes. Anything else leaves the flag as it is: an import never clears it. */
const YES = /^(true|yes|y|1|x|dnc)$/i;

/** One mapped column: trimmed, control characters collapsed, and capped at what
 * the edit form will accept back. Shared by the contact and lead row mappers. */
function csvCell(
  row: string[],
  mapping: CsvField[],
  field: Exclude<CsvField, "skip">,
): string {
  const idx = mapping.indexOf(field);
  return idx >= 0 ? (cap(row[idx], FIELD_MAX[field]) ?? "") : "";
}

/** "Ada Lovelace" → first + last, each capped like its own column. Both mappers
 * accept a single Full name column and split it the same way. */
function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.split(/\s+/);
  return {
    firstName: cap(parts[0], FIELD_MAX.firstName) ?? "",
    lastName: cap(parts.slice(1).join(" "), FIELD_MAX.lastName) ?? "",
  };
}

export interface CsvRowPreview {
  index: number;
  input: ContactInput;
  problem: string | null;
  willMergeWith: { id: string; name: string } | null;
}

/** The person every import row names, whatever record it becomes. */
export interface CsvPerson {
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  hqPhone?: string;
  directPhone?: string;
  jobTitle?: string;
  linkedinUrl?: string;
  companyName?: string;
  /** The contact's hard Do-Not-Call flag, raised only (createOrMergeContact never lowers it). */
  doNotCall?: boolean;
}

/**
 * A row's person, or why the row cannot be imported. Shared by the contact and
 * lead importers, which used to carry this validation twice — a name (split
 * from "Full name" when that is all there is) and an email or phone to dedup on.
 * `get` is exposed so a caller can read its own extra columns.
 */
export function rowToPerson(
  row: string[],
  mapping: CsvField[],
): { person: CsvPerson; get: (field: Exclude<CsvField, "skip">) => string } | { error: string } {
  // Capped per column (see `csvCell`): an over-long cell imports happily and then
  // makes the record unsaveable from the edit modal, which re-parses what it shows.
  const get = (field: Exclude<CsvField, "skip">): string => csvCell(row, mapping, field);

  let firstName = get("firstName");
  let lastName = get("lastName");
  const fullName = get("fullName");
  if (!firstName && fullName) ({ firstName, lastName } = splitFullName(fullName));
  if (!firstName) return { error: "Missing name" };

  const email = get("email") || undefined;
  const phone = get("phone") || undefined;
  if (!email && !phone) return { error: "No email or phone to match the person on" };
  if (email && !normalizeEmail(email)) return { error: `Invalid email: ${email}` };

  return {
    get,
    person: {
      firstName,
      lastName,
      email,
      phone,
      hqPhone: get("hqPhone") || undefined,
      directPhone: get("directPhone") || undefined,
      jobTitle: get("jobTitle") || undefined,
      linkedinUrl: get("linkedinUrl") || undefined,
      companyName: get("companyName") || undefined,
      doNotCall: YES.test(get("doNotCall")) || undefined,
    },
  };
}

export function rowToContactInput(
  row: string[],
  mapping: CsvField[],
): ContactInput | { error: string } {
  const parsed = rowToPerson(row, mapping);
  if ("error" in parsed) return parsed;
  const { person, get } = parsed;
  return {
    ...person,
    preferredLanguage: "en" as const,
    source: "import",
    sourceDetail: "csv-import",
    notes: get("notes") || undefined,
  };
}

/** Dedup preview: which rows create vs merge into existing contacts. */
export async function previewImport(
  db: DbOrTx,
  rows: string[][],
  mapping: CsvField[],
): Promise<CsvRowPreview[]> {
  const previews: CsvRowPreview[] = [];
  for (let i = 0; i < rows.length; i++) {
    const parsed = rowToContactInput(rows[i]!, mapping);
    if ("error" in parsed) {
      previews.push({
        index: i,
        input: { firstName: rows[i]!.join(" ").slice(0, 60) } as ContactInput,
        problem: parsed.error,
        willMergeWith: null,
      });
      continue;
    }
    const existing = await findByNormalizedIdentity(
      db,
      normalizeEmail(parsed.email),
      normalizePhone(parsed.phone),
    );
    previews.push({
      index: i,
      input: parsed,
      problem: null,
      willMergeWith: existing
        ? { id: existing.id, name: `${existing.firstName} ${existing.lastName}`.trim() }
        : null,
    });
  }
  return previews;
}

export function assertRowCap(rows: readonly string[][]): void {
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new CsvImportError(`Too many rows (max ${MAX_IMPORT_ROWS}).`);
  }
}

export interface PeopleImportTally {
  created: number;
  merged: number;
  skipped: number;
  skippedDuplicates: SkippedDuplicate[];
  /** Rows refused for a blank required field (Corwin), each with the sentence. */
  refused: RefusedRow[];
}

/** A CSV row refused, 1-based, with why. */
export interface RefusedRow {
  row: number;
  name: string;
  reason: string;
}

/**
 * The reject-on-duplicate import loop, shared by contacts and leads: parse each
 * row, `create` it (true = a new record, false = merged into one), and turn a
 * duplicate refusal into a reported row rather than a failed import.
 */
export async function importPeople<P extends CsvPerson>(
  rows: string[][],
  parse: (row: string[]) => P | { error: string },
  create: (parsed: P) => Promise<boolean>,
): Promise<PeopleImportTally> {
  assertRowCap(rows);
  const tally: PeopleImportTally = { created: 0, merged: 0, skipped: 0, skippedDuplicates: [], refused: [] };
  for (const [i, row] of rows.entries()) {
    const parsed = parse(row);
    if ("error" in parsed) {
      tally.skipped++;
      continue;
    }
    try {
      if (await create(parsed)) tally.created++;
      else tally.merged++;
    } catch (err) {
      // `create` ran in a savepoint, so a refused row left nothing behind.
      if (err instanceof RequiredFieldsError) {
        tally.refused.push({ row: i + 1, name: `${parsed.firstName} ${parsed.lastName ?? ""}`.trim(), reason: err.message });
        tally.skipped++;
        continue;
      }
      const dup = asDuplicate(
        err,
        i,
        `${parsed.firstName} ${parsed.lastName ?? ""}`.trim(),
        parsed.companyName ?? null,
      );
      if (!dup) throw err;
      tally.skippedDuplicates.push(dup);
      tally.skipped++;
    }
  }
  return tally;
}

/**
 * The contact-backed record import loop, shared by partners and partnership
 * leads: merge each row's contact, skip it as `deduped` when that contact
 * already has the record (so a re-run is idempotent per person), else `create`.
 */
export async function importContactRecords(
  tx: DbOrTx,
  rows: string[][],
  mapping: CsvField[],
  actorUserId: string,
  record: {
    exists: (contactId: string) => Promise<unknown>;
    create: (
      contact: { contactId: string; companyId: string | null },
      parsed: ContactInput,
      row: string[],
    ) => Promise<void>;
  },
): Promise<{ created: number; skipped: number; deduped: number }> {
  assertRowCap(rows);
  let created = 0;
  let skipped = 0;
  let deduped = 0;
  for (const row of rows) {
    const parsed = rowToContactInput(row, mapping);
    if ("error" in parsed) {
      skipped++;
      continue;
    }
    const contact = await createOrMergeContact(tx, parsed, { actorUserId });
    if (await record.exists(contact.contactId)) {
      deduped++;
      continue;
    }
    await record.create(contact, parsed, row);
    created++;
  }
  return { created, skipped, deduped };
}

/**
 * `columns` may name the contacts' custom fields (`cf:<key>`, Corwin):
 * a row whose value the field refuses is skipped, as the review said it
 * would be, and a new contact's values are saved with it.
 */
export function commitImport(
  tx: DbOrTx,
  rows: string[][],
  columns: (CsvField | CustomColumn)[],
  actorUserId: string,
  fields: readonly CustomField[] = [],
): Promise<PeopleImportTally> {
  const mapping = builtinMapping(columns);
  return importPeople(
    rows,
    (row) => {
      const parsed = rowToContactInput(row, mapping);
      if ("error" in parsed) return parsed;
      const read = rowCustomValues(row, columns, fields);
      return "error" in read ? read : { ...parsed, custom: read.values };
    },
    // A savepoint a row, so one refused for a blank required field (Corwin) leaves nothing.
    ({ custom, ...parsed }) =>
      tx.transaction(async (sp) => {
        const made = await createOrMergeContact(sp, parsed, {
          actorUserId,
          // Reject a person we already hold and report the row (Bastian: reject, not merge).
          onDuplicate: "reject",
        });
        await setCustomValues(sp, { entity: "contact", recordId: made.contactId, values: custom, actorUserId, onlyBlank: true });
        await enforceRequired(sp, "contact", made.contactId, made.created ? "all" : custom);
        return made.created;
      }),
  );
}
