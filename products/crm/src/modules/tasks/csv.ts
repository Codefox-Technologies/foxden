import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { tasks } from "@/db/schema";
import { CsvImportError, parseCsv } from "@/modules/capture/csv";
import {
  cellOf,
  csvInstant,
  DATE_SHAPE,
  importColumns,
  importRecordRows,
  importUsers,
  targetNamed,
  targetText,
  TARGET_FIELDS,
  userNamed,
  type ImportUser,
  type RecordImportTally,
} from "@/modules/capture/record-csv";
import { renameRecords } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { completeTask, createTask, type TaskKind } from "./service";

/**
 * Tasks from a CSV (FNC-528): each row is a task, open or done, owned by an
 * active teammate (the importer when the row names nobody), on the
 * opportunity, contact or company it names, or on nothing. A done row is
 * completed through `completeTask`, dated its Done on day, so its timeline
 * entry and the Tasks done figures read the day it was really done.
 *
 * The Tasks export's headings map back in (Title, Contact, Deal, Owner, Due,
 * Status); its SLA column is the system's and is ignored.
 */

export const TASK_CSV_FIELDS = ["title", "body", "dueAt", "owner", "kind", "status", "doneOn", ...TARGET_FIELDS, "skip"] as const;
export type TaskCsvField = (typeof TASK_CSV_FIELDS)[number];

/** Guess a column mapping from the headings (en + fr). */
export function guessTaskMapping(headers: readonly string[]): TaskCsvField[] {
  return headers.map((raw) => {
    const h = raw.trim().toLowerCase();
    if (/^(title|task|subject|to ?do|titre|tâche|tache)$/.test(h)) return "title";
    if (/^((done|completed|finished|closed)( on| at| date)?|date (done|completed))$/.test(h)) return "doneOn";
    if (/(due|deadline|échéance|echeance)/.test(h)) return "dueAt";
    if (/(owner|assigned|assignee|^rep$|propriétaire|responsable)/.test(h)) return "owner";
    if (/^(kind|type|task type|channel)$/.test(h)) return "kind";
    if (/^(status|state|statut)$/.test(h)) return "status";
    if (/(deal|opportunit)/.test(h)) return "dealTitle";
    if (/mail/.test(h)) return "contactEmail";
    if (/(company|organi[sz]ation|account|société|societe|entreprise)/.test(h)) return "companyName";
    if (/^(contact|name|full ?name|person|contact name|nom)$/.test(h)) return "contactName";
    if (/(note|body|description|details|comment)/.test(h)) return "body";
    return "skip";
  });
}

const KINDS: readonly TaskKind[] = ["call", "email"];
const OPEN = new Set(["", "open", "overdue", "to do", "todo", "pending", "not started", "in progress"]);
const DONE = new Set(["done", "completed", "complete", "closed", "finished", "yes"]);

interface TaskPlan {
  title: string;
  body: string | null;
  dueAt: Date | null;
  ownerId: string;
  kind: TaskKind | null;
  /** When it was done; null for an open task. */
  doneAt: Date | null;
  dealId: string | null;
  contactId: string | null;
  companyId: string | null;
}

/** One row checked: what to write, or why not (in the default words). */
export async function planTaskRow(
  db: DbOrTx,
  people: readonly ImportUser[],
  row: readonly string[],
  columns: readonly string[],
  actorUserId: string,
  now = new Date(),
): Promise<{ plan: TaskPlan } | { problem: string }> {
  const get = (field: TaskCsvField, max?: number) => cellOf(row, columns, field, max);
  const title = get("title", 300);
  if (!title) return { problem: "No title: map the task's title" };

  const due = get("dueAt");
  const dueAt = due ? csvInstant(due, "close") : null;
  if (due && !dueAt) return { problem: `Due “${due}” is not a date: ${DATE_SHAPE}` };

  const ownerSaid = get("owner");
  const owner = ownerSaid ? userNamed(people, ownerSaid, true) : { id: actorUserId };
  if ("error" in owner) return { problem: owner.error };

  const kindSaid = get("kind").toLowerCase();
  if (kindSaid && !KINDS.includes(kindSaid as TaskKind)) return { problem: `Kind “${get("kind")}” is call, email or blank` };

  const status = get("status").toLowerCase();
  const doneSaid = get("doneOn");
  if (!OPEN.has(status) && !DONE.has(status)) return { problem: `Status “${get("status")}” is open or done` };
  // A done date says it was done, whatever the status column left blank.
  const done = DONE.has(status) || (!!doneSaid && status === "");
  let doneAt: Date | null = null;
  if (done) {
    if (doneSaid) {
      const at = csvInstant(doneSaid, "close");
      if (!at) return { problem: `Done on “${doneSaid}” is not a date: ${DATE_SHAPE}` };
      if (csvInstant(doneSaid, "start")! > now) return { problem: `Done on “${doneSaid}” is in the future` };
      doneAt = at > now ? now : at;
    } else doneAt = now;
  }

  const target = await targetNamed(db, row, columns);
  if (target && "error" in target) return { problem: target.error };
  return {
    plan: {
      title,
      body: get("body", 10_000) || null,
      dueAt,
      ownerId: owner.id,
      kind: (kindSaid as TaskKind) || null,
      doneAt,
      dealId: target?.dealId ?? null,
      contactId: target?.contactId ?? null,
      companyId: target?.companyId ?? null,
    },
  };
}

/** The same task on the same record, due at the same time and not dismissed: what a second run of one file finds. */
async function heldTask(db: DbOrTx, plan: TaskPlan) {
  const on = plan.dealId
    ? eq(tasks.dealId, plan.dealId)
    : plan.contactId
      ? and(eq(tasks.contactId, plan.contactId), isNull(tasks.dealId))
      : plan.companyId
        ? and(eq(tasks.subjectType, "company"), eq(tasks.subjectId, plan.companyId))
        : and(isNull(tasks.contactId), isNull(tasks.dealId), isNull(tasks.subjectId));
  const [hit] = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        on,
        sql`lower(trim(${tasks.title})) = lower(${plan.title})`,
        plan.dueAt ? eq(tasks.dueAt, plan.dueAt) : isNull(tasks.dueAt),
        isNull(tasks.dismissedAt),
      ),
    )
    .limit(1);
  return hit ?? null;
}

export interface TaskRowPreview {
  index: number;
  problem: string | null;
  known: string | null;
  title: string;
  due: string;
  owner: string;
  on: string;
  status: string;
}

export async function previewTaskImport(db: DbOrTx, rows: readonly string[][], columns: readonly string[], actorUserId: string): Promise<TaskRowPreview[]> {
  const [settings, people] = await Promise.all([getSettings(db), importUsers(db)]);
  const words = (text: string) => renameRecords(text, settings);
  const out: TaskRowPreview[] = [];
  for (const [index, row] of rows.entries()) {
    const checked = await planTaskRow(db, people, row, columns, actorUserId);
    const get = (field: TaskCsvField) => cellOf(row, columns, field, 120);
    const base = { index, title: get("title") || row.join(" ").slice(0, 60), due: get("dueAt"), owner: get("owner"), on: targetText(row, columns) };
    if ("problem" in checked) out.push({ ...base, status: get("status"), problem: words(checked.problem), known: null });
    else out.push({ ...base, status: checked.plan.doneAt ? "done" : "open", problem: null, known: (await heldTask(db, checked.plan)) ? words("Already here") : null });
  }
  return out;
}

export function taskColumns(headers: readonly string[], mapping?: Readonly<Record<string, string>> | readonly string[]): TaskCsvField[] {
  return importColumns(headers, guessTaskMapping(headers), mapping, TASK_CSV_FIELDS, []) as TaskCsvField[];
}

/**
 * A CSV's text imported as the Import tasks screen imports it (`import_tasks`
 * over MCP): each task made by `actorUserId`, theirs when the row names no owner.
 */
export async function importTasksCsv(
  tx: DbOrTx,
  text: string,
  actorUserId: string,
  opts: { mapping?: Readonly<Record<string, string>> | readonly string[] } = {},
): Promise<RecordImportTally> {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvImportError("The CSV needs a header row and at least one data row.");
  const columns = taskColumns(rows[0]!, opts.mapping);
  const [settings, people] = await Promise.all([getSettings(tx), importUsers(tx)]);
  const now = new Date();
  return importRecordRows<TaskPlan>(
    tx,
    rows.slice(1),
    settings,
    async (row) => {
      const checked = await planTaskRow(tx, people, row, columns, actorUserId, now);
      const name = cellOf(row, columns, "title", 120) || row.join(" ").slice(0, 60);
      return "problem" in checked ? { problem: checked.problem, name } : { plan: checked.plan, name };
    },
    async (sp, plan) => {
      if (await heldTask(sp, plan)) return "duplicate";
      const taskId = await createTask(sp, {
        title: plan.title,
        body: plan.body,
        dealId: plan.dealId,
        contactId: plan.contactId,
        ...(plan.companyId && !plan.contactId && !plan.dealId ? { subjectType: "company" as const, subjectId: plan.companyId } : {}),
        ownerId: plan.ownerId,
        createdBy: actorUserId,
        dueAt: plan.dueAt,
        kind: plan.kind,
      });
      if (plan.doneAt) await completeTask(sp, taskId, actorUserId, plan.doneAt);
      return "created";
    },
    () => null,
  );
}
