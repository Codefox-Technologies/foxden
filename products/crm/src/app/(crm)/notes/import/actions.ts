"use server";

import { requireUser } from "@/lib/session";
import { commitRecordCsv, previewRecordCsv, remapRecordCsv, type RecordCsvPreview } from "@/lib/record-import-actions";
import type { RecordImportTally } from "@/modules/capture/record-csv";
import { importNotesCsv, noteColumns, previewNoteImport, type NoteCsvField, type NoteRowPreview } from "@/modules/activities/notes-csv";

type NoteCsvPreview = RecordCsvPreview<NoteCsvField, NoteRowPreview>;

export async function previewNoteCsvAction(formData: FormData): Promise<NoteCsvPreview> {
  await requireUser();
  return previewRecordCsv(formData, async (_db, headers) => noteColumns(headers), previewNoteImport);
}

export async function remapNoteCsvAction(csvText: string, mapping: NoteCsvField[]): Promise<NoteCsvPreview> {
  await requireUser();
  return remapRecordCsv(csvText, mapping, previewNoteImport);
}

export async function commitNoteCsvAction(csvText: string, mapping: NoteCsvField[]): Promise<RecordImportTally | { error: string }> {
  const user = await requireUser();
  // Notes land on contacts, companies and opportunities: each list's timeline is fresh again.
  return commitRecordCsv(csvText, mapping, (tx, text, columns) => importNotesCsv(tx, text, user.id, { mapping: columns }), "/contacts");
}
