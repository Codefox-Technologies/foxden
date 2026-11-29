import { and, count, countDistinct, eq, isNotNull, sql } from "drizzle-orm";
import type { EventActor } from "@/lib/audit/log";
import { ValidationError } from "@/lib/ceremony/errors";
import type { Db, DbOrTx } from "@/lib/db/client";
import { db } from "@/lib/db/client";
import { auditEvents, bulkBatches, documents, fields, recipients } from "@/lib/db/schema";
import { InvalidFieldError } from "@/lib/documents/fields";
import { InvalidStateError, sendDocument } from "@/lib/documents/service";
import { instantiate } from "@/lib/documents/templates";
import { newId } from "@/lib/ids";
import { registerHandler } from "@/lib/jobs/handlers";
import { enqueueJob } from "@/lib/jobs/service";
import { BULK_MAX_ROWS, type BulkRow, type BulkTemplateShape, validateRows } from "./csv";
import { refuseOnPlayground } from "@/lib/playground";

/**
 * Bulk send: one template, many people, one separate document per row.
 *
 * Confirming a batch writes the batch row and one `bulk.send` job per row in
 * ONE transaction, then returns; nothing is created or mailed in the request,
 * so a 500-row batch cannot time out and a crashed worker resumes from the
 * outbox (a lease that expires is reaped and the row runs again). Each job
 * creates the document and sends it through the very calls a single send uses
 * (`instantiate`, then `sendDocument`), so a bulk document's audit chain is
 * exactly a single send's: `created`, then `sent` per invitee.
 *
 * Pacing: the invite emails ride the existing `email.send` jobs, which the
 * worker drains in batches. Rows are also staggered here, so a large batch
 * trickles into that queue instead of landing as a 500-job wall in front of
 * everything else the instance mails.
 */

/** Gap between consecutive rows' due times. 500 rows spread over about two minutes. */
export const BULK_ROW_SPACING_MS = 250;

/** The row's reasons, thrown before anything is written. */
export class BulkValidationError extends Error {
  constructor(public readonly rows: { row: number; errors: string[] }[]) {
    super(`${rows.length} row${rows.length === 1 ? "" : "s"} cannot be sent`);
  }
}

/** What a template offers a bulk row. Throws when it is not a live template. */
export async function templateShape(dbx: DbOrTx, templateId: string): Promise<BulkTemplateShape> {
  const [tpl] = await dbx.select().from(documents).where(eq(documents.id, templateId)).limit(1);
  if (!tpl || tpl.deletedAt || tpl.kind !== "template")
    throw new InvalidStateError(`template not found: ${templateId}`);
  const placeholders = await dbx.select().from(recipients).where(eq(recipients.documentId, templateId));
  const tplFields = await dbx.select().from(fields).where(eq(fields.documentId, templateId));
  return {
    roles: placeholders.map((p) => ({ roleName: p.roleName ?? p.name, role: p.role })),
    prefillable: tplFields
      .filter((f) => f.type === "text" || f.type === "checkbox")
      .map((f) => ({ fieldId: f.id, label: f.label, type: f.type as "text" | "checkbox" })),
  };
}

export interface BulkJobPayload extends Record<string, unknown> {
  batchId: string;
  row: number;
  templateId: string;
  ownerId: string | null;
  input: BulkRow;
  actor?: EventActor;
}

/**
 * Validates every row and, only if all are clean, records the batch and
 * enqueues its jobs atomically. `ownerId` becomes each document's owner, the
 * same person a single create-from-template would have used.
 */
export async function createBulkBatch(
  dbx: Db,
  input: { templateId: string; ownerId: string; rows: BulkRow[]; actor?: EventActor },
): Promise<{ id: string; total: number }> {
  // One document per row, each to somebody else: the opposite of send-to-self.
  refuseOnPlayground("Bulk send");
  if (input.rows.length === 0) throw new InvalidStateError("A batch needs at least one row");
  if (input.rows.length > BULK_MAX_ROWS)
    throw new InvalidStateError(`A batch is at most ${BULK_MAX_ROWS} rows; got ${input.rows.length}`);
  return dbx.transaction(async (tx) => {
    const shape = await templateShape(tx, input.templateId);
    const bad = validateRows(shape, input.rows);
    if (bad.length > 0) throw new BulkValidationError(bad);
    const [tpl] = await tx
      .select({ title: documents.title })
      .from(documents)
      .where(eq(documents.id, input.templateId));
    const id = newId("bbt");
    await tx.insert(bulkBatches).values({
      id,
      templateId: input.templateId,
      title: tpl.title,
      createdBy: input.ownerId,
      totalCount: input.rows.length,
    });
    const start = Date.now();
    for (const [row, rowInput] of input.rows.entries()) {
      const payload: BulkJobPayload = {
        batchId: id,
        row,
        templateId: input.templateId,
        ownerId: input.ownerId,
        input: rowInput,
        ...(input.actor ? { actor: input.actor } : {}),
      };
      await enqueueJob(tx, "bulk.send", payload, {
        runAt: new Date(start + row * BULK_ROW_SPACING_MS),
        idempotencyKey: `bulk.send:${id}:${row}`,
      });
    }
    return { id, total: input.rows.length };
  });
}

/** Rows the service itself refused are permanent; anything else (a dropped connection) is worth another try. */
const isPermanent = (e: unknown): boolean =>
  e instanceof InvalidStateError || e instanceof InvalidFieldError || e instanceof ValidationError;

async function recordFailure(dbx: DbOrTx, batchId: string, row: number, error: string): Promise<void> {
  // Guarded on the row not being recorded yet: a job that failed, wrote this,
  // and was re-run after a crash must not count the same row twice.
  const entry = JSON.stringify([{ row: row + 1, error: error.slice(0, 500) }]);
  await dbx
    .update(bulkBatches)
    .set({
      failures: sql`${bulkBatches.failures} || ${entry}::jsonb`,
      failedCount: sql`${bulkBatches.failedCount} + 1`,
    })
    .where(
      and(
        eq(bulkBatches.id, batchId),
        sql`NOT ${bulkBatches.failures} @> ${JSON.stringify([{ row: row + 1 }])}::jsonb`,
      ),
    );
}

/**
 * One row: create the draft, stamp it with its batch, send it, all in one
 * transaction, so a failure leaves no half-made document. A job re-run after a
 * crash that landed AFTER the commit finds the row's document and stops.
 */
export async function runBulkRow(
  dbx: Db,
  p: BulkJobPayload,
  attempt: { attempts: number; maxAttempts: number },
): Promise<void> {
  const [existing] = await dbx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.bulkBatchId, p.batchId), eq(documents.bulkRow, p.row)))
    .limit(1);
  if (existing) return;
  try {
    await dbx.transaction(async (tx) => {
      const { id } = await instantiate(tx, p.templateId, {
        ownerId: p.ownerId,
        title: p.input.title,
        bindings: p.input.bindings,
        prefill: p.input.prefill,
        actor: p.actor,
      });
      await tx
        .update(documents)
        .set({ bulkBatchId: p.batchId, bulkRow: p.row })
        .where(eq(documents.id, id));
      await sendDocument(tx as unknown as Db, id, p.actor);
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // A refusal will not change on retry; a transient error is retried until
    // the budget is spent, and only then is the row given up on.
    if (isPermanent(e) || attempt.attempts >= attempt.maxAttempts) {
      await recordFailure(dbx, p.batchId, p.row, message);
      return;
    }
    throw e;
  }
}

/** Wired by the worker entrypoint with the other handlers. */
export function registerBulkHandlers(): void {
  registerHandler("bulk.send", async (payload, job) => runBulkRow(db, payload as BulkJobPayload, job));
}

export interface BatchProgress {
  id: string;
  templateId: string;
  title: string;
  createdBy: string | null;
  createdAt: Date;
  total: number;
  /** Documents created and sent. */
  sent: number;
  /** Documents every signer has signed. */
  completed: number;
  failed: number;
  failures: { row: number; error: string }[];
  /** Rows not yet created or failed: still queued or being retried. */
  pending: number;
}

/** How many of a batch's documents the chain shows were not emailed, because mail was off when they went out. */
export async function batchNotEmailed(dbx: DbOrTx, batchId: string): Promise<number> {
  const [row] = await dbx
    .select({ n: countDistinct(documents.id) })
    .from(documents)
    .innerJoin(auditEvents, eq(auditEvents.documentId, documents.id))
    .where(
      and(
        eq(documents.bulkBatchId, batchId),
        eq(auditEvents.type, "email_suppressed"),
        sql`${auditEvents.payload}->>'reason' = 'mail_off'`,
        sql`${auditEvents.payload}->>'emailType' = 'invite'`,
      ),
    );
  return row.n;
}

export async function getBatchProgress(dbx: DbOrTx, batchId: string): Promise<BatchProgress | null> {
  const [b] = await dbx.select().from(bulkBatches).where(eq(bulkBatches.id, batchId)).limit(1);
  if (!b) return null;
  const [sent] = await dbx
    .select({ n: count() })
    .from(documents)
    .where(and(eq(documents.bulkBatchId, batchId), isNotNull(documents.sentAt)));
  const [completed] = await dbx
    .select({ n: count() })
    .from(documents)
    .where(and(eq(documents.bulkBatchId, batchId), isNotNull(documents.completedAt)));
  return {
    id: b.id,
    templateId: b.templateId,
    title: b.title,
    createdBy: b.createdBy,
    createdAt: b.createdAt,
    total: b.totalCount,
    sent: sent.n,
    completed: completed.n,
    failed: b.failedCount,
    failures: b.failures,
    pending: Math.max(0, b.totalCount - sent.n - b.failedCount),
  };
}
