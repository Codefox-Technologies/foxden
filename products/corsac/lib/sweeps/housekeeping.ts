import { and, asc, eq, exists, gt, inArray, isNotNull, isNull, lt, ne, notExists, notLike, or, sql, type SQL } from "drizzle-orm";
import { accessCodeSubject } from "@/lib/access-code";
import { verifyChain } from "@/lib/audit/log";
import { listVersionedKeys } from "@/lib/ceremony/guards";
import { purgeExpiredHandoffs } from "@/lib/ceremony/handoff";
import { env } from "@/lib/config/env";
import { db, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import {
  accessLog,
  artifactRevisions,
  auditEvents,
  chainAnchors,
  documents,
  fields,
  jobOutbox,
  otpCodes,
  recipients,
  signatureIdentities,
} from "@/lib/db/schema";
import { registerHandler } from "@/lib/jobs/handlers";
import { enqueueJob, retryJob } from "@/lib/jobs/service";
import { instanceAlert } from "@/lib/email/templates";
import { deleteObject, objectExists } from "@/lib/storage";
import { purgeOldAiUsage } from "@/lib/ai/usage";
import { playground, playgroundOn } from "@/lib/playground";
import { PLAYGROUND_SAMPLE_PREFIX } from "@/lib/playground-seed";
import { purgeOldPlaygroundUsage } from "@/lib/playground-usage";
import { expireDueDocuments } from "./expiry";
import { sendDueReminders } from "./reminders";

const HOUR_MS = 3600e3;
const DAY_MS = 86400e3;
const WEEK_MS = 7 * DAY_MS;
/** See reconcileChains on why it pages. */
const RECONCILE_BATCH = 200;
/** Counted from creation. */
const PURGE_AGE_MS = 30 * DAY_MS;

/**
 * A terminal document with no revision 1. Its `seal:${id}` outbox row decides: failed or dead is retried,
 * because the dead row holds the key and a fresh enqueue would silently do nothing; pending or running is
 * skipped; absent is an anomaly, so one is enqueued and reported.
 * A document merely past `expiresAt` is not terminal here: expireDueDocuments enqueues its seal.
 */
export async function rearmUnsealedSeals(dbx: Db): Promise<number> {
  const candidates = await dbx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        isNull(documents.deletedAt),
        // A playground sample is never sealed. Only on the playground: elsewhere a file with that name is an ordinary
        // document.
        playgroundOn()
          ? or(isNull(documents.sourceFilename), notLike(documents.sourceFilename, `${PLAYGROUND_SAMPLE_PREFIX}%`))
          : undefined,
        or(
          isNotNull(documents.completedAt),
          isNotNull(documents.declinedAt),
          isNotNull(documents.voidedAt),
          exists(
            db
              .select({ one: sql`1` })
              .from(auditEvents)
              .where(and(eq(auditEvents.documentId, documents.id), eq(auditEvents.type, "expired"))),
          ),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(artifactRevisions)
            .where(and(eq(artifactRevisions.documentId, documents.id), eq(artifactRevisions.revision, 1))),
        ),
      ),
    );
  let rearmed = 0;
  for (const { id } of candidates) {
    const [job] = await dbx
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.idempotencyKey, `seal:${id}`))
      .limit(1);
    if (!job) {
      console.warn(`[sweep] terminal unsealed document ${id} has no seal job: enqueueing one`);
      await enqueueJob(dbx, "seal.terminal", { documentId: id }, { idempotencyKey: `seal:${id}` });
      rearmed++;
    } else if (job.status === "failed" || job.status === "dead") {
      if (await retryJob(dbx, job.id)) rearmed++;
    } else if (job.status === "done") {
      // A done seal committed revision 1 by construction, so this needs a person: never retry a done job.
      console.warn(`[sweep] document ${id} has a done seal job but no revision 1: investigate`);
    }
    // the pipeline is already on it
  }
  return rearmed;
}

interface ReconcileReport {
  documentsChecked: number;
  /** Values of artifact_revisions.file_key with no bytes behind them. */
  missingObjects: { documentId: string; fileKey: string }[];
  brokenChains: { documentId: string; brokenAtSeq: number }[];
}

/**
 * A restore or a purge that lost the files leaves the database untouched, so the loss would show only when a
 * counterparty opens a verify link. Paged, because verifyChain rehashes every event of a document. It does not
 * check chain_anchors: anchoring is skipped for test documents, with TSA off or with no TSA set, so a missing
 * anchor is not an anomaly.
 */
export async function reconcileChains(
  dbx: Db,
  batchSize: number = RECONCILE_BATCH,
): Promise<ReconcileReport> {
  const report: ReconcileReport = { documentsChecked: 0, missingObjects: [], brokenChains: [] };
  let cursor = "";
  for (;;) {
    const page = await dbx
      .selectDistinct({ documentId: artifactRevisions.documentId })
      .from(artifactRevisions)
      .where(gt(artifactRevisions.documentId, cursor))
      .orderBy(asc(artifactRevisions.documentId))
      .limit(batchSize);
    if (page.length === 0) break;
    cursor = page[page.length - 1]!.documentId;

    const ids = page.map((r) => r.documentId);
    const revisions = await dbx
      .select({ documentId: artifactRevisions.documentId, fileKey: artifactRevisions.fileKey })
      .from(artifactRevisions)
      .where(inArray(artifactRevisions.documentId, ids));
    for (const rev of revisions) {
      if (!(await objectExists(rev.fileKey))) {
        report.missingObjects.push({ documentId: rev.documentId, fileKey: rev.fileKey });
        console.error(
          `[sweep] artifact ${rev.fileKey} (document ${rev.documentId}) has no bytes in storage`,
        );
      }
    }

    for (const documentId of ids) {
      const result = await verifyChain(dbx, documentId);
      if (!result.ok) {
        report.brokenChains.push({ documentId, brokenAtSeq: result.brokenAtSeq });
        console.error(`[sweep] audit chain for ${documentId} breaks at seq ${result.brokenAtSeq}`);
      }
    }
    report.documentsChecked += ids.length;
  }
  return report;
}

/** Rows and bytes, 30 days after creation. */
export async function purgeTestModeDocuments(dbx: Db, now: Date = new Date()): Promise<number> {
  return purgeDocuments(dbx, () =>
    and(
      eq(documents.kind, "document"),
      eq(documents.testMode, true),
      lt(documents.createdAt, new Date(now.getTime() - PURGE_AGE_MS)),
    )!,
  );
}

/**
 * Every document and template older than `PLAYGROUND_RETENTION_DAYS`, whatever its state, and with them the
 * in-app notices (a notice keeps the title), the saved signatures unused for as long, and old AI counts. A
 * no-op on every other install.
 */
export async function purgePlaygroundData(
  dbx: Db,
  now: Date = new Date(),
): Promise<{ documents: number; signatures: number; aiDays: number }> {
  const config = playground();
  if (!config) return { documents: 0, signatures: 0, aiDays: 0 };
  const cutoff = new Date(now.getTime() - config.retentionDays * DAY_MS);
  const purgedDocuments = await purgeDocuments(dbx, () => lt(documents.createdAt, cutoff)!, {
    beforeDelete: (tx, id) => tx.execute(sql`DELETE FROM inbox_notices WHERE href = ${`/documents/${id}`}`),
  });
  const stale = await dbx
    .select({ id: signatureIdentities.id, imageKey: signatureIdentities.imageKey })
    .from(signatureIdentities)
    .where(lt(signatureIdentities.lastUsedAt, cutoff));
  for (const sig of stale) {
    await dbx.delete(signatureIdentities).where(eq(signatureIdentities.id, sig.id));
    await deleteObject(sig.imageKey).catch((err) =>
      console.warn(`[sweep] playground purge: failed to delete saved signature ${sig.imageKey}`, err),
    );
  }
  const aiDays = (await purgeOldAiUsage(dbx, now)) + (await purgeOldPlaygroundUsage(dbx, now));
  return { documents: purgedDocuments, signatures: stale.length, aiDays };
}

/**
 * One transaction per document: collect every storage key, delete the outbox rows and OTP rows (email payloads
 * carry the recipient's name, address and signing link), the evidence rows, the access log, then the document.
 * Storage is deleted after the commit, best effort: a crash leaves orphan bytes, never a dangling record.
 */
async function purgeDocuments(
  dbx: Db,
  conds: () => SQL,
  opts: { beforeDelete?: (tx: Tx, documentId: string) => Promise<unknown> } = {},
): Promise<number> {
  const candidates = await dbx.select({ id: documents.id }).from(documents).where(conds());
  let purged = 0;
  for (const { id } of candidates) {
    const keys = await dbx.transaction(async (tx): Promise<string[] | null> => {
      // Re-check under the transaction: a concurrent sweep may have won.
      const [doc] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id), conds()));
      if (!doc) return null;

      const ks: string[] = [];
      if (doc.sourceFileKey) ks.push(doc.sourceFileKey);
      if (doc.certificateFileKey) ks.push(doc.certificateFileKey);
      const revs = await tx
        .select({ fileKey: artifactRevisions.fileKey })
        .from(artifactRevisions)
        .where(eq(artifactRevisions.documentId, id));
      ks.push(...revs.map((r) => r.fileKey));
      const sigs = await tx
        .select({ key: fields.signatureImageKey })
        .from(fields)
        .where(and(eq(fields.documentId, id), isNotNull(fields.signatureImageKey)));
      ks.push(...sigs.map((s) => s.key!));
      // The master adoptions are keyed on the recipient id, which no database column points at. List them before the
      // cascade removes the ids, or the signer's handwriting stays in storage forever.
      const rcpIds = (
        await tx.select({ id: recipients.id }).from(recipients).where(eq(recipients.documentId, id))
      ).map((r) => r.id);
      for (const rcpId of rcpIds) ks.push(...(await listVersionedKeys(rcpId)));

      // Every job kind carries documentId in its payload, `webhook.deliver` one level down, so these two clauses
      // also free the document's idempotency keys.
      await tx
        .delete(jobOutbox)
        .where(
          and(
            or(
              sql`${jobOutbox.payload}->>'documentId' = ${id}`,
              sql`${jobOutbox.payload}->'payload'->>'documentId' = ${id}`,
            ),
            // Never delete a running job's row: its handler's inserts would hit FK errors and its bytes become orphans.
            ne(jobOutbox.status, "running"),
          ),
        );
      // OTP rows are keyed by the signing tokens, readable only before the recipients cascade.
      const tokens = (
        await tx
          .select({ token: recipients.signingToken })
          .from(recipients)
          .where(and(eq(recipients.documentId, id), isNotNull(recipients.signingToken)))
      ).map((r) => r.token!);
      if (tokens.length > 0)
        await tx
          .delete(otpCodes)
          .where(inArray(otpCodes.subject, [...tokens, ...tokens.map(accessCodeSubject)]));

      await tx.delete(artifactRevisions).where(eq(artifactRevisions.documentId, id));
      await tx.delete(chainAnchors).where(eq(chainAnchors.documentId, id));
      await tx.delete(auditEvents).where(eq(auditEvents.documentId, id));
      await tx.delete(accessLog).where(eq(accessLog.documentId, id));
      if (opts.beforeDelete) await opts.beforeDelete(tx, id);
      await tx.delete(documents).where(eq(documents.id, id));
      return ks;
    });
    if (keys === null) continue;
    purged++;
    for (const key of keys) {
      try {
        await deleteObject(key);
      } catch (err) {
        console.warn(`[sweep] purge of ${id}: failed to delete object ${key}`, err);
      }
    }
  }
  return purged;
}

/** The idempotency key is the next hour window, so restarts and retries never stack jobs. */
export async function enqueueReminderSweep(dbx: DbOrTx, now: Date = new Date()): Promise<void> {
  const nextWindow = Math.floor(now.getTime() / HOUR_MS) + 1;
  await enqueueJob(
    dbx,
    "reminder.sweep",
    {},
    { runAt: new Date(now.getTime() + HOUR_MS), idempotencyKey: `reminder.sweep:${nextWindow}` },
  );
}

/** The same windowed key, a week wide. */
export async function enqueueChainReconcile(dbx: DbOrTx, now: Date = new Date()): Promise<void> {
  const nextWeek = Math.floor(now.getTime() / WEEK_MS) + 1;
  await enqueueJob(
    dbx,
    "chain.reconcile",
    {},
    { runAt: new Date(now.getTime() + WEEK_MS), idempotencyKey: `chain.reconcile:${nextWeek}` },
  );
}

/** The same windowed key, a day wide. */
export async function enqueueTestmodePurge(dbx: DbOrTx, now: Date = new Date()): Promise<void> {
  const nextDay = Math.floor(now.getTime() / DAY_MS) + 1;
  await enqueueJob(
    dbx,
    "testmode.purge",
    {},
    { runAt: new Date(now.getTime() + DAY_MS), idempotencyKey: `testmode.purge:${nextDay}` },
  );
}

/**
 * Both handlers enqueue their next window before any body runs, so a body that keeps failing cannot break the
 * chain.
 */
export function registerSweepHandlers(): void {
  registerHandler("reminder.sweep", async () => {
    await enqueueReminderSweep(db);
    await expireDueDocuments(db);
    await sendDueReminders(db);
    await rearmUnsealedSeals(db);
    await purgeExpiredHandoffs(db);
  });
  registerHandler("testmode.purge", async () => {
    await enqueueTestmodePurge(db);
    await purgeTestModeDocuments(db);
    // A no-op off the playground.
    await purgePlaygroundData(db);
  });
  registerHandler("chain.reconcile", async () => {
    await enqueueChainReconcile(db);
    const report = await reconcileChains(db);
    const problems = report.missingObjects.length + report.brokenChains.length;
    if (problems === 0) return;
    // One summary per window, keyed so a retry cannot mail twice. It must not throw: a failing alert would fail
    // the job.
    const to = env().OPS_EMAIL;
    if (!to) return;
    await enqueueJob(
      db,
      "email.send",
      {
        ...instanceAlert({
          to,
          subject: `Corsac Sign: the weekly records check found ${problems} problem${problems === 1 ? "" : "s"}`,
          body:
            `Checked ${report.documentsChecked} document${report.documentsChecked === 1 ? "" : "s"}. ` +
            `Signed files missing from storage: ${report.missingObjects.length} ` +
            `(${report.missingObjects.slice(0, 5).map((m) => m.fileKey).join(", ") || "none"}). ` +
            `Audit trails that no longer add up: ${report.brokenChains.length} ` +
            `(${report.brokenChains.slice(0, 5).map((b) => `${b.documentId} at entry ${b.brokenAtSeq}`).join(", ") || "none"}). ` +
            `A missing file usually means a restore that skipped the corsac-data volume. ` +
            `An audit trail that does not add up needs investigating now.`,
        }),
      },
      { idempotencyKey: `chain.reconcile.alert:${Math.floor(Date.now() / WEEK_MS)}` },
    );
  });
}
