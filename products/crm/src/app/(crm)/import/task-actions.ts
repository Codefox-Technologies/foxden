"use server";

import { requireUser } from "@/lib/session";
import { commitRecordCsv, previewRecordCsv, remapRecordCsv, type RecordCsvPreview } from "@/lib/record-import-actions";
import type { RecordImportTally } from "@/modules/capture/record-csv";
import { importTasksCsv, previewTaskImport, taskColumns, type TaskCsvField, type TaskRowPreview } from "@/modules/tasks/csv";

type TaskCsvPreview = RecordCsvPreview<TaskCsvField, TaskRowPreview>;

export async function previewTaskCsvAction(formData: FormData): Promise<TaskCsvPreview> {
  const user = await requireUser();
  return previewRecordCsv(formData, async (_db, headers) => taskColumns(headers), (db, rows, columns) => previewTaskImport(db, rows, columns, user.id));
}

export async function remapTaskCsvAction(csvText: string, mapping: TaskCsvField[]): Promise<TaskCsvPreview> {
  const user = await requireUser();
  return remapRecordCsv(csvText, mapping, (db, rows, columns) => previewTaskImport(db, rows, columns, user.id));
}

export async function commitTaskCsvAction(csvText: string, mapping: TaskCsvField[]): Promise<RecordImportTally | { error: string }> {
  const user = await requireUser();
  return commitRecordCsv(csvText, mapping, (tx, text, columns) => importTasksCsv(tx, text, user.id, { mapping: columns }), "/tasks");
}
