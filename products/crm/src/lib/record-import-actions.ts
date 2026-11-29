import { revalidatePath } from "next/cache";
import { db, type DbOrTx } from "@/db/client";
import { actionError } from "@codefox/shared/http/action";
import { parseCsv, readCsvUpload } from "@/modules/capture/csv";

/**
 * The three server actions behind a record importer's wizard (opportunities,
 * notes, tasks; FNC-527, FNC-528): read and preview the upload, preview it
 * again under a changed mapping, and commit it through the module's own
 * `import…Csv`, the same function the MCP tool calls. Each entity's
 * actions file checks who is asking, then hands over to these.
 */

/** The first fifty rows are what the review shows. */
const PREVIEW_ROWS = 51;

export interface RecordCsvPreview<F extends string, R> {
  headers: string[];
  mapping: F[];
  totalRows: number;
  preview: R[];
  csvText: string;
  error?: string;
}

type Columns<F> = (db: DbOrTx, headers: readonly string[]) => Promise<F[]>;
type Preview<R> = (db: DbOrTx, rows: readonly string[][], columns: readonly string[]) => Promise<R[]>;

export async function previewRecordCsv<F extends string, R>(formData: FormData, columns: Columns<F>, preview: Preview<R>): Promise<RecordCsvPreview<F, R>> {
  const upload = await readCsvUpload(formData);
  if ("error" in upload) return { headers: [], mapping: [], totalRows: 0, preview: [], csvText: "", error: upload.error };
  const headers = upload.rows[0]!;
  const mapping = await columns(db, headers);
  return { headers, mapping, totalRows: upload.rows.length - 1, preview: await preview(db, upload.rows.slice(1, PREVIEW_ROWS), mapping), csvText: upload.text };
}

export async function remapRecordCsv<F extends string, R>(csvText: string, mapping: F[], preview: Preview<R>): Promise<RecordCsvPreview<F, R>> {
  const rows = parseCsv(csvText);
  return { headers: rows[0] ?? [], mapping, totalRows: rows.length - 1, preview: await preview(db, rows.slice(1, PREVIEW_ROWS), mapping), csvText };
}

export async function commitRecordCsv<T extends object>(
  csvText: string,
  mapping: readonly string[],
  run: (tx: DbOrTx, text: string, mapping: readonly string[]) => Promise<T>,
  listPath: string,
): Promise<T | { error: string }> {
  try {
    const result = await db.transaction((tx) => run(tx, csvText, mapping));
    revalidatePath(listPath);
    return result;
  } catch (e) {
    return actionError(e, "Import failed.");
  }
}
