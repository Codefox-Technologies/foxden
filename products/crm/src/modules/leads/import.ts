import { desc, eq } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action";
import type { DbOrTx } from "@/db/client";
import { contacts, leads } from "@/db/schema";
import { DuplicateContactError } from "@/modules/contacts/dedup";
import { updateContact } from "@/modules/contacts/service";
import type { ContactPatch } from "@/modules/contacts/validation";
import {
  guessMapping,
  importPeople,
  parseCsv,
  rowToPerson,
  type CsvField,
  type CsvPerson,
  type PeopleImportTally,
} from "@/modules/capture/csv";
import { leadSourceRowsRefusal, optionSlug, savedLeadSources, SettingsError } from "@/modules/settings/registry";
import { activeCustomFields, setCustomValues } from "@/modules/custom-fields/service";
import { builtinMapping, CustomFieldError, customRowsRefusal, mapCustomHeaders, rowCustomValues, type CustomColumn, type CustomField } from "@/modules/custom-fields/values";
import { defaultPipeline } from "@/modules/pipelines/service";
import { createInboundLead, updateLead } from "./service";
import { enforceRequired } from "@/modules/data-model/required";

/**
 * Rows go through createInboundLead, so contact dedup applies. "Notes" becomes the lead's message. No
 * first-response task for an import.
 */
interface LeadImportInput extends CsvPerson {
  leadSource?: string;
  vertical?: string;
  companySize?: string;
  location?: string;
  message?: string;
}

export function leadRowToInput(
  row: string[],
  mapping: CsvField[],
): LeadImportInput | { error: string } {
  const parsed = rowToPerson(row, mapping);
  if ("error" in parsed) return parsed;
  const { person, get } = parsed;
  return {
    ...person,
    leadSource: get("leadSource") || undefined,
    vertical: get("vertical") || undefined,
    companySize: get("companySize") || undefined,
    location: get("location") || undefined,
    message: get("notes") || undefined,
  };
}

/**
 * `skip` reports the row; `fill_blanks` also fills the person's empty fields, and their newest lead's
 * empty custom fields. A value already held is never overwritten.
 */
const ON_DUPLICATE = ["skip", "fill_blanks"] as const;
type OnDuplicate = (typeof ON_DUPLICATE)[number];

const FILLABLE = ["lastName", "email", "phone", "hqPhone", "directPhone", "jobTitle", "linkedinUrl", "leadSource", "vertical", "companySize", "location"] as const;

async function fillBlanks(tx: DbOrTx, contactId: string, row: LeadImportInput, custom: Record<string, unknown>, actorUserId: string): Promise<boolean> {
  const [held] = await tx.select().from(contacts).where(eq(contacts.id, contactId)).limit(1);
  if (!held) return false;
  const patch: ContactPatch = {};
  for (const key of FILLABLE) {
    const value = row[key]?.trim();
    if (value && !held[key]) patch[key] = value;
  }
  if (row.companyName && !held.companyId) patch.companyName = row.companyName;
  if (Object.keys(patch).length > 0) await updateContact(tx, contactId, patch, actorUserId);
  // Their newest lead has its own source, size, vertical and region, which the Leads list shows.
  const [lead] = await tx.select().from(leads).where(eq(leads.contactId, contactId)).orderBy(desc(leads.createdAt)).limit(1);
  if (!lead) return Object.keys(patch).length > 0;
  const own: Parameters<typeof updateLead>[2] = {};
  for (const key of ["leadSource", "vertical", "companySize", "location"] as const) {
    const value = row[key]?.trim();
    if (value && !lead[key]) own[key] = value;
  }
  if (Object.keys(own).length > 0) await updateLead(tx, lead.id, own, actorUserId);
  const { changed } = await setCustomValues(tx, { entity: "lead", recordId: lead.id, values: custom, actorUserId, onlyBlank: true });
  return Object.keys(patch).length + Object.keys(own).length + changed.length > 0;
}

export async function commitLeadsImport(
  tx: DbOrTx,
  rows: string[][],
  columns: (CsvField | CustomColumn)[],
  brandId: string,
  actorUserId: string,
  /** The active custom fields `columns` may name (`mapCustomHeaders`). */
  fields: readonly CustomField[] = [],
  onDuplicate: OnDuplicate = "skip",
): Promise<PeopleImportTally & { filled: number }> {
  let filled = 0;
  const mapping = builtinMapping(columns);
  // A refused custom value refuses the whole file, every bad row named, before anything is written.
  const bad = new Map<string, number[]>();
  for (const [i, row] of rows.entries()) {
    const read = rowCustomValues(row, columns, fields);
    // A row skipped anyway is not held up by its custom cells.
    if ("error" in read && !("error" in leadRowToInput(row, mapping))) bad.set(read.error, [...(bad.get(read.error) ?? []), i + 1]);
  }
  if (bad.size > 0) throw new CustomFieldError(customRowsRefusal(bad));

  // Every row off a saved lead-source list is refused in one sentence before anything is written, so one
  // upload shows every problem. `createInboundLead` checks each row again.
  const saved = await savedLeadSources(tx);
  if (saved) {
    const off = new Map<string, number[]>();
    for (const [i, row] of rows.entries()) {
      const parsed = leadRowToInput(row, mapping);
      const typed = "error" in parsed ? undefined : parsed.leadSource?.trim();
      if (!typed || saved.list.includes(optionSlug(typed))) continue;
      const at = off.get(typed);
      if (at) at.push(i + 1);
      else off.set(typed, [i + 1]);
    }
    if (off.size > 0) throw new SettingsError(leadSourceRowsRefusal(off, saved.list, saved.noun));
  }
  const tally = await importPeople(
    rows,
    (row) => {
      const parsed = leadRowToInput(row, mapping);
      if ("error" in parsed) return parsed;
      const read = rowCustomValues(row, columns, fields);
      return { ...parsed, custom: "error" in read ? {} : read.values };
    },
    // A savepoint a row, so one refused for a blank required field leaves nothing.
    ({ custom, ...parsed }) => tx.transaction(async (tx) => {
      const made = await createInboundLead(tx, {
        // companySize is stored in the CSV's own words; leadSource must be on the workspace's list once one is
        // saved, checked above.
        ...parsed,
        brandId,
        source: "import",
        sourceDetail: "csv-import",
        createSlaTask: false,
        actorUserId,
        // The rep who runs the import owns the leads they add, not the shared inbox.
        ownerId: actorUserId,
        // A re-import creates a fresh, owned lead rather than folding into a stale open one.
        skipFold: true,
        // Reject a person we already hold and report the row rather than creating a duplicate.
        onDuplicate: "reject",
      });
      await setCustomValues(tx, { entity: "lead", recordId: made.leadId, values: custom, actorUserId, onlyBlank: true });
      if (made.createdLead) {
        await enforceRequired(tx, "lead", made.leadId);
        await enforceRequired(tx, "contact", made.contactId);
      }
      return made.createdLead;
    }).catch(async (err: unknown) => {
      // In a savepoint of its own, then the row is still reported as a duplicate.
      if (onDuplicate === "fill_blanks" && err instanceof DuplicateContactError) {
        const done = await tx.transaction((tx) => fillBlanks(tx, err.match.contactId, parsed, custom, actorUserId)).catch((fill: unknown) => {
          // An email or mobile another person already holds is not theirs to take: the row stays a duplicate,
          // unfilled.
          if (isUniqueViolation(fill)) return false;
          throw fill;
        });
        if (done) filled++;
      }
      throw err;
    }),
  );
  return { ...tally, filled };
}

/** Into the default pipeline's brand, each lead owned by `actorUserId`. */
export async function importLeadsCsv(tx: DbOrTx, text: string, actorUserId: string, onDuplicate: OnDuplicate = "skip") {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new SettingsError("The CSV needs a header row and at least one data row.");
  const pipeline = await defaultPipeline(tx);
  if (!pipeline) throw new SettingsError("No default pipeline configured.");
  const headers = rows[0]!;
  const fields = await activeCustomFields(tx, "lead");
  return commitLeadsImport(tx, rows.slice(1), mapCustomHeaders(headers, guessMapping(headers), fields), pipeline.brandId, actorUserId, fields, onDuplicate);
}
