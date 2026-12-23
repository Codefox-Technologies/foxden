import type { DbOrTx } from "@/db/client";
import { commitImport, CSV_FIELD_LABELS, CsvImportError, guessMapping, parseCsv, type CsvField } from "@/modules/capture/csv";
import { importColumns } from "@/modules/capture/record-csv";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { mapCustomHeaders } from "@/modules/custom-fields/values";

const CONTACT_CSV_FIELDS = Object.keys(CSV_FIELD_LABELS) as CsvField[];

/**
 * As the Import contacts screen and `import_records` import it: headings mapped the same way, or as
 * `mapping` says, a person already here skipped and reported.
 */
export async function importContactsCsv(
  tx: DbOrTx,
  text: string,
  actorUserId: string,
  opts: { mapping?: Readonly<Record<string, string>> | readonly string[] } = {},
) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvImportError("The CSV needs a header row and at least one data row.");
  const headers = rows[0]!;
  const fields = await activeCustomFields(tx, "contact");
  const columns = importColumns(headers, mapCustomHeaders(headers, guessMapping(headers), fields), opts.mapping, CONTACT_CSV_FIELDS, fields);
  return commitImport(tx, rows.slice(1), columns, actorUserId, fields);
}
