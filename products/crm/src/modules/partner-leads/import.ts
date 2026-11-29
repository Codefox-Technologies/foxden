import type { DbOrTx } from "@/db/client";
import { CSV_FIELD_LABELS, CsvImportError, guessMapping, importContactRecords, parseCsv, type CsvField } from "@/modules/capture/csv";
import { importColumns } from "@/modules/capture/record-csv";
import { defaultPipeline } from "@/modules/pipelines/service";
import { findPartnerLeadByContact } from "./repository";
import { createPartnerLeadForContact } from "./service";

/**
 * Mass-import Potential Partnership Leads from a CSV. Reuses the shared CSV
 * parser/mapping (parseCsv + guessMapping → rowToContactInput). Each row merges
 * the contact (deduped by mobile/email) then creates a partnership lead for it.
 *
 * Dedup: one contact keeps one partnership lead per brand. Re-importing the same
 * list skips rows whose contact already has a partner lead (counted as
 * `deduped`), so a re-run is idempotent per person rather than piling up
 * duplicate leads for the same people.
 */
export async function commitPartnerLeadsImport(
  tx: DbOrTx,
  rows: string[][],
  mapping: CsvField[],
  brandId: string,
  actorUserId: string,
): Promise<{ created: number; skipped: number; deduped: number }> {
  return importContactRecords(tx, rows, mapping, actorUserId, {
    exists: (contactId) => findPartnerLeadByContact(tx, contactId, brandId),
    create: async ({ contactId, companyId }, parsed) => {
      await createPartnerLeadForContact(tx, {
        contactId,
        companyId,
        brandId,
        source: "import",
        sourceDetail: "csv-import",
        message: parsed.notes,
        displayName: parsed.firstName,
        companyName: parsed.companyName,
        actorUserId,
        ownerId: actorUserId,
      });
    },
  });
}

/**
 * A CSV's text imported as the Import partnership leads screen imports an upload (and
 * `import_partner_leads` over MCP, FNC-529): into the default pipeline's
 * brand, its person's columns mapped by heading or as `mapping` says.
 */
export async function importPartnerLeadsCsv(
  tx: DbOrTx,
  text: string,
  actorUserId: string,
  opts: { mapping?: Readonly<Record<string, string>> | readonly string[] } = {},
) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvImportError("The CSV needs a header row and at least one data row.");
  const pipeline = await defaultPipeline(tx);
  if (!pipeline) throw new CsvImportError("No default pipeline configured.");
  const headers = rows[0]!;
  const columns = importColumns(headers, guessMapping(headers), opts.mapping, Object.keys(CSV_FIELD_LABELS) as CsvField[], []) as CsvField[];
  return commitPartnerLeadsImport(tx, rows.slice(1), columns, pipeline.brandId, actorUserId);
}
