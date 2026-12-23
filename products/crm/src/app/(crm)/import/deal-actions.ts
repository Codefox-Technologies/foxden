"use server";

import { requireUser } from "@/lib/session";
import { commitRecordCsv, previewRecordCsv, remapRecordCsv, type RecordCsvPreview } from "@/lib/record-import-actions";
import type { RecordImportTally } from "@/modules/capture/record-csv";
import type { CustomColumn } from "@/modules/custom-fields/values";
import { dealColumns, importDealsCsv, previewDealImport, type DealCsvField, type DealRowPreview } from "@/modules/deals/csv";

type Column = DealCsvField | CustomColumn;
type DealCsvPreview = RecordCsvPreview<Column, DealRowPreview>;

export async function previewDealCsvAction(formData: FormData): Promise<DealCsvPreview> {
  await requireUser();
  return previewRecordCsv(formData, (db, headers) => dealColumns(db, headers), previewDealImport);
}

export async function remapDealCsvAction(csvText: string, mapping: Column[]): Promise<DealCsvPreview> {
  await requireUser();
  return remapRecordCsv(csvText, mapping, previewDealImport);
}

export async function commitDealCsvAction(csvText: string, mapping: Column[]): Promise<RecordImportTally | { error: string }> {
  const user = await requireUser();
  return commitRecordCsv(csvText, mapping, (tx, text, columns) => importDealsCsv(tx, text, user.id, { mapping: columns }), "/deals");
}
