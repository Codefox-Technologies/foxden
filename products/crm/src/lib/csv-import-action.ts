import { revalidatePath } from "next/cache";
import { db, type DbOrTx } from "@/db/client";
import { actionError } from "@codefox/shared/http/action";
import { guessMapping, parseCsv, readCsvUpload, type CsvField } from "@/modules/capture/csv";
import { activeCustomFields } from "@/modules/custom-fields/service";
import {
  builtinMapping,
  mapCustomHeaders,
  withCustomProblems,
  type CustomColumn,
  type CustomEntity,
  type CustomField,
} from "@/modules/custom-fields/values";
import { defaultPipeline } from "@/modules/pipelines/service";
import { requireUser } from "@/lib/session";

/**
 * The body of a one-step CSV import action — leads, partners, partnership
 * leads: read the upload, auto-map its columns, find the brand the default
 * pipeline belongs to, commit in one transaction, revalidate the list. The
 * three actions were the same forty lines apart from the commit call.
 */
export async function importCsvIntoBrand<R extends object>(
  formData: FormData,
  listPath: string,
  commit: (
    tx: DbOrTx,
    csv: { headers: string[]; rows: string[][]; mapping: CsvField[]; brandId: string },
  ) => Promise<R>,
): Promise<R | { error: string }> {
  const upload = await readCsvUpload(formData);
  if ("error" in upload) return upload;
  const headers = upload.rows[0]!;
  const pipeline = await defaultPipeline(db);
  if (!pipeline) return { error: "No default pipeline configured." };
  try {
    const result = await db.transaction((tx) =>
      commit(tx, {
        headers,
        rows: upload.rows.slice(1),
        mapping: guessMapping(headers),
        brandId: pipeline.brandId,
      }),
    );
    revalidatePath(listPath);
    return result;
  } catch (e) {
    return actionError(e, "Import failed.");
  }
}

/** What the review step draws: the columns, their mapping, the first fifty rows. */
export interface CsvPreviewState<F extends string, P> {
  headers: string[];
  mapping: (F | CustomColumn)[];
  totalRows: number;
  preview: P[];
  csvText: string;
  error?: string;
}

/**
 * The three steps of a reviewed CSV import (upload, remap, commit) for one
 * record type with custom fields: contacts and companies. They were the same
 * sixty lines apart from the guess, the preview and the commit call. Each
 * product action file still exports its own async wrappers, since a "use
 * server" module may only export async functions it declares.
 */
export function makeCsvActions<F extends string, P extends { index: number; problem: string | null }, C extends object>({
  entity,
  guess,
  preview,
  commit,
  path,
}: {
  entity: CustomEntity;
  guess: (headers: string[]) => F[];
  preview: (db: DbOrTx, rows: string[][], mapping: (F | "skip")[]) => Promise<P[]>;
  commit: (
    tx: DbOrTx,
    rows: string[][],
    mapping: (F | CustomColumn)[],
    fields: readonly CustomField[],
    actorUserId: string,
  ) => Promise<C>;
  path: string;
}) {
  /** The first fifty rows as the review shows them; a custom value the field refuses is the row's problem. */
  const review = async (rows: string[][], mapping: (F | CustomColumn)[], fields: readonly CustomField[]) => {
    const data = rows.slice(1, 51);
    return withCustomProblems(await preview(db, data, builtinMapping(mapping)), data, mapping, fields);
  };

  return {
    async preview(formData: FormData): Promise<CsvPreviewState<F, P>> {
      await requireUser();
      const upload = await readCsvUpload(formData);
      if ("error" in upload) {
        return { headers: [], mapping: [], totalRows: 0, preview: [], csvText: "", error: upload.error };
      }
      const { text, rows } = upload;
      const headers = rows[0]!;
      // A heading with a field's label or key maps to it (Corwin).
      const fields = await activeCustomFields(db, entity);
      const mapping = mapCustomHeaders(headers, guess(headers), fields);
      return { headers, mapping, totalRows: rows.length - 1, preview: await review(rows, mapping, fields), csvText: text };
    },

    async remap(csvText: string, mapping: (F | CustomColumn)[]): Promise<CsvPreviewState<F, P>> {
      await requireUser();
      const rows = parseCsv(csvText);
      const headers = rows[0] ?? [];
      const previewRows = await review(rows, mapping, await activeCustomFields(db, entity));
      return { headers, mapping, totalRows: rows.length - 1, preview: previewRows, csvText };
    },

    async commit(csvText: string, mapping: (F | CustomColumn)[]): Promise<C | { error: string }> {
      const user = await requireUser();
      const rows = parseCsv(csvText);
      try {
        const result = await db.transaction(async (tx) =>
          commit(tx, rows.slice(1), mapping, await activeCustomFields(tx, entity), user.id),
        );
        revalidatePath(path);
        return result;
      } catch (e) {
        return actionError(e, "Import failed.");
      }
    },
  };
}
