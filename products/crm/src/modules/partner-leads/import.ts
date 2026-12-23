import type { DbOrTx } from "@/db/client";
import { CSV_FIELD_LABELS, CsvImportError, guessMapping, importContactRecords, parseCsv, type CsvField } from "@/modules/capture/csv";
import { importColumns } from "@/modules/capture/record-csv";
import { defaultPipeline } from "@/modules/pipelines/service";
import { findPartnerLeadByContact } from "./repository";
import { createPartnerLeadForContact } from "./service";

/**
 * One contact keeps one partnership lead per brand, so re-importing a list skips people who already have
 * one (counted as `deduped`).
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

/** Into the default pipeline's brand. */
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
