import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { activities } from "@/db/schema";
import { CsvImportError, parseCsv } from "@/modules/capture/csv";
import {
  cellOf,
  csvInstant,
  DATE_SHAPE,
  importColumns,
  importRecordRows,
  targetNamed,
  targetText,
  TARGET_FIELDS,
  type RecordImportTally,
} from "@/modules/capture/record-csv";
import { renameRecords } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { recordActivity } from "./service";

/**
 * Notes from a CSV (FNC-528; Anselm's launch review: "CSV import for deals and
 * notes"). Each row is one note, dated the day the row says, on the
 * opportunity, contact or company it names: a note's history moves with the
 * team. A row that names nothing, or a record that is not here (or two that
 * share the name), is refused with the reason; nothing is made to hang a note on.
 */

export const NOTE_CSV_FIELDS = ["date", "title", "body", ...TARGET_FIELDS, "skip"] as const;
export type NoteCsvField = (typeof NOTE_CSV_FIELDS)[number];

/** How long a note may be: the timeline's add-note limit. */
const BODY_MAX = 10_000;

/** Guess a column mapping from the headings (en + fr). */
export function guessNoteMapping(headers: readonly string[]): NoteCsvField[] {
  return headers.map((raw) => {
    const h = raw.trim().toLowerCase();
    if (/^(date|when|day|occurred( at| on)?|logged( at| on)?|created( at| on)?|note date|date de la note)$/.test(h)) return "date";
    if (/^(title|subject|heading|titre|sujet|objet)$/.test(h)) return "title";
    if (/(deal|opportunit)/.test(h)) return "dealTitle";
    if (/mail/.test(h)) return "contactEmail";
    if (/(company|organi[sz]ation|account|société|societe|entreprise)/.test(h)) return "companyName";
    if (/^(contact|name|full ?name|person|contact name|nom)$/.test(h)) return "contactName";
    if (/(note|body|text|content|comment|description|message|détail|detail)/.test(h)) return "body";
    return "skip";
  });
}

interface NotePlan {
  at: Date;
  title: string;
  body: string;
  subjectType: "deal" | "contact" | "company";
  subjectId: string;
  contactId: string | null;
  dealId: string | null;
}

/** One row checked: what to write, or why not (in the default words). */
export async function planNoteRow(db: DbOrTx, row: readonly string[], columns: readonly string[], now = new Date()): Promise<{ plan: NotePlan } | { problem: string }> {
  const body = cellOf(row, columns, "body", BODY_MAX);
  if (!body) return { problem: "No note: map the column holding its text" };
  const day = cellOf(row, columns, "date");
  if (!day) return { problem: "No date: a note is dated the day it was written" };
  const at = csvInstant(day, "start");
  if (!at) return { problem: `Date “${day}” is not a date: ${DATE_SHAPE}` };
  if (at > now) return { problem: `Date “${day}” is in the future` };
  const target = await targetNamed(db, row, columns);
  if (!target) return { problem: "Name what the note is on: a contact's email or name, a company, or an opportunity" };
  if ("error" in target) return { problem: target.error };
  const [subjectType, subjectId] = target.dealId
    ? (["deal", target.dealId] as const)
    : target.contactId
      ? (["contact", target.contactId] as const)
      : (["company", target.companyId!] as const);
  return {
    plan: {
      at,
      title: cellOf(row, columns, "title", 200) || "Note",
      body,
      subjectType,
      subjectId,
      contactId: target.contactId,
      dealId: target.dealId,
    },
  };
}

/** The same note on the same record at the same moment: what a second run of one file finds. */
async function heldNote(db: DbOrTx, plan: NotePlan) {
  const [hit] = await db
    .select({ id: activities.id })
    .from(activities)
    .where(
      and(
        eq(activities.kind, "note"),
        eq(activities.subjectType, plan.subjectType),
        eq(activities.subjectId, plan.subjectId),
        eq(activities.occurredAt, plan.at),
        eq(activities.body, plan.body),
      ),
    )
    .limit(1);
  return hit ?? null;
}

export interface NoteRowPreview {
  index: number;
  problem: string | null;
  known: string | null;
  date: string;
  on: string;
  note: string;
}

export async function previewNoteImport(db: DbOrTx, rows: readonly string[][], columns: readonly string[]): Promise<NoteRowPreview[]> {
  const nouns = await getSettings(db);
  const words = (text: string) => renameRecords(text, nouns);
  const out: NoteRowPreview[] = [];
  for (const [index, row] of rows.entries()) {
    const checked = await planNoteRow(db, row, columns);
    const base = { index, date: cellOf(row, columns, "date", 40), on: targetText(row, columns), note: cellOf(row, columns, "body", 120) || row.join(" ").slice(0, 60) };
    if ("problem" in checked) out.push({ ...base, problem: words(checked.problem), known: null });
    else out.push({ ...base, problem: null, known: (await heldNote(db, checked.plan)) ? words("Already here") : null });
  }
  return out;
}

export function noteColumns(headers: readonly string[], mapping?: Readonly<Record<string, string>> | readonly string[]): NoteCsvField[] {
  return importColumns(headers, guessNoteMapping(headers), mapping, NOTE_CSV_FIELDS, []) as NoteCsvField[];
}

/**
 * A CSV's text imported as the Import notes screen imports it (`import_notes`
 * over MCP): each note written by `actorUserId`, dated its row's day.
 */
export async function importNotesCsv(
  tx: DbOrTx,
  text: string,
  actorUserId: string,
  opts: { mapping?: Readonly<Record<string, string>> | readonly string[] } = {},
): Promise<RecordImportTally> {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvImportError("The CSV needs a header row and at least one data row.");
  const columns = noteColumns(rows[0]!, opts.mapping);
  const now = new Date();
  return importRecordRows<NotePlan>(
    tx,
    rows.slice(1),
    await getSettings(tx),
    async (row) => {
      const checked = await planNoteRow(tx, row, columns, now);
      const name = targetText(row, columns) || cellOf(row, columns, "body", 60);
      return "problem" in checked ? { problem: checked.problem, name } : { plan: checked.plan, name };
    },
    async (sp, plan) => {
      if (await heldNote(sp, plan)) return "duplicate";
      await recordActivity(sp, {
        kind: "note",
        subjectType: plan.subjectType,
        subjectId: plan.subjectId,
        contactId: plan.contactId,
        dealId: plan.dealId,
        actorUserId,
        title: plan.title,
        body: plan.body,
        occurredAt: plan.at,
        payload: { source: "csv-import" },
      });
      return "created";
    },
    () => null,
  );
}
