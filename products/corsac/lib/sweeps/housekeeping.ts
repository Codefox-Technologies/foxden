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
  notifications,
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

/**
 * Housekeeping behind the worker's periodic ticks (spec §9–§11): the hourly
 * `reminder.sweep` runs expiry (§9), auto-reminders (§9), and the
 * terminal-but-unsealed re-arm (§11) and the purge of phone-signing handoffs
 * that expired unused; the daily `testmode.purge` hard-deletes
 * 30-day-old test-mode documents (§10); the weekly `chain.reconcile` proves
 * the sealed artifacts this instance catalogues are still on disk and their
 * chains still reconcile. The §9 sweep bodies live in their own
 * modules (expiry.ts, reminders.ts) — this file owns the tick wiring and the
 * §10/§11 bodies.
 */

const HOUR_MS = 3600e3;
const DAY_MS = 86400e3;
const WEEK_MS = 7 * DAY_MS;
/** Documents per reconciliation page — see reconcileChains on why it pages. */
const RECONCILE_BATCH = 200;
/** §10: test-mode documents purge 30 days after creation. */
const PURGE_AGE_MS = 30 * DAY_MS;

/**
 * §11: a terminal document with no artifact revision 1 means the seal
 * pipeline never finished. Its `seal:${id}` outbox row — the unique
 * idempotency key every terminal transition enqueues under — decides the
 * move: failed/dead → retryJob, because the dead row HOLDS the key, so a
 * fresh enqueue would onConflictDoNothing and silently change nothing;
 * pending/running → the pipeline is already on it, skip; absent → an
 * anomaly (every terminal transition enqueues in-tx), so enqueue one and
 * say so.
 *
 * Terminal here = completedAt/declinedAt/voidedAt set, or a processed
 * `expired` audit event. Raw `expiresAt <= now` is deliberately NOT
 * terminal for the re-arm: a pre-sweep expired doc belongs to
 * expireDueDocuments, which enqueues its own seal job.
 */
export async function rearmUnsealedSeals(dbx: Db): Promise<number> {
  const candidates = await dbx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        isNull(documents.deletedAt),
        // A playground sample is terminal by design and is never sealed (lib/playground-seed.ts). Only on the
        // playground: anywhere else a file merely named like one is an ordinary document whose seal is retried.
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
      // A done seal.terminal committed revision 1 by construction — this
      // needs a human, and retrying a done job is not a thing.
      console.warn(`[sweep] document ${id} has a done seal job but no revision 1: investigate`);
    }
    // pending/running → the pipeline is already on it.
  }
  return rearmed;
}

export interface ReconcileReport {
  documentsChecked: number;
  /** artifact_revisions.file_key values with no bytes behind them. */
  missingObjects: { documentId: string; fileKey: string }[];
  brokenChains: { documentId: string; brokenAtSeq: number }[];
}

/**
 * Weekly reconciliation: every sealed artifact this instance says it holds
 * must actually be there, and every audit chain must still reconcile.
 *
 * The failure this exists to catch is silent by construction. `artifact_revisions`
 * is the catalogue of evidence; the bytes live in a separate store. A restore
 * that skipped the volume, a half-applied purge, a filesystem that dropped a
 * file — none of them touch the database, so the product keeps listing a
 * sealed document and only discovers the bytes are gone when a counterparty
 * opens a `/verify/{vtoken}` link, which is the worst possible moment.
 *
 * PAGED, because both checks are expensive per document: verifyChain loads
 * EVERY audit event for a document and rehashes the chain, so a single pass
 * over an instance's whole history is O(all events). Cursoring on documentId
 * keeps each page bounded and lets a run that dies resume from a fresh scan
 * rather than from nothing.
 *
 * It deliberately does NOT check chain_anchors. A document with no anchor row
 * is not an anomaly: runChainAnchor legitimately no-ops when `doc.testMode`,
 * `!TSA_ENABLED`, or the TSA list is empty (lib/seal/pipeline.ts), so "no
 * anchor" and "anchoring failed" are indistinguishable from here — and a sweep
 * that cried wolf about every test-mode document would be turned off.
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

/**
 * §10: test-mode documents are practice runs — 30 days after creation the
 * whole trail goes, rows and bytes (`purgeDocuments`, below).
 */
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
 * The playground's retention (lib/playground.ts): every document and template
 * older than `PLAYGROUND_RETENTION_DAYS`, live, test, sent or tombstoned
 * alike, goes the way a 30-day-old test document does above, rows and bytes,
 * through the same `purgeDocuments`. The in-app notifications that name one
 * go with it (a notification keeps the title after the document is gone), as
 * do the saved signatures nobody has used for as long, and the AI counts that
 * can no longer refuse anything. A no-op on every other install.
 */
export async function purgePlaygroundData(
  dbx: Db,
  now: Date = new Date(),
): Promise<{ documents: number; signatures: number; aiDays: number }> {
  const config = playground();
  if (!config) return { documents: 0, signatures: 0, aiDays: 0 };
  const cutoff = new Date(now.getTime() - config.retentionDays * DAY_MS);
  const purgedDocuments = await purgeDocuments(dbx, () => lt(documents.createdAt, cutoff)!, {
    beforeDelete: (tx, id) => tx.delete(notifications).where(eq(notifications.documentId, id)),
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
  // The upload and send counts go with the AI counts: nothing reads a day before yesterday.
  const aiDays = (await purgeOldAiUsage(dbx, now)) + (await purgeOldPlaygroundUsage(dbx, now));
  return { documents: purgedDocuments, signatures: stale.length, aiDays };
}

/**
 * The whole trail of every document `conds` selects, rows and bytes. One
 * transaction per doc: collect every storage key, wipe the doc's outbox trail
 * and leftover OTP rows (email payloads carry recipient name/email/HTML with
 * the signing link: the same PII-must-not-persist rule behind the
 * api_idempotency GC), delete the restrict-FK evidence rows (artifact
 * revisions, chain anchors, audit events) plus the access log, then the
 * document row (recipients and fields cascade). Storage deletion happens AFTER
 * the commit, best-effort: a missing object must never dead the purge; at
 * worst a crash leaves orphan bytes, never a dangling record. `conds` is
 * re-checked under each document's transaction, so a concurrent sweep that
 * won is skipped.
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
      // Re-check under the transaction — a concurrent sweep may have won.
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
      // The master adoptions are keyed on the recipient id (signatures/<rcp>-<n>),
      // which no DB column points at — field-keyed collection above misses them,
      // leaving the signer's handwritten signature in storage forever. Enumerate
      // them before the recipients cascade removes the ids.
      const rcpIds = (
        await tx.select({ id: recipients.id }).from(recipients).where(eq(recipients.documentId, id))
      ).map((r) => r.id);
      for (const rcpId of rcpIds) ks.push(...(await listVersionedKeys(rcpId)));

      // The outbox trail: every job kind that references a document carries
      // documentId in its payload — email.send, seal.terminal/timestamp,
      // chain.anchor, email.completion at the top level, webhook.deliver
      // one level down — so these two clauses also free the doc's
      // idempotency keys (seal:${id}, anchor:${id}:*, wh:*, …).
      await tx
        .delete(jobOutbox)
        .where(
          and(
            or(
              sql`${jobOutbox.payload}->>'documentId' = ${id}`,
              sql`${jobOutbox.payload}->'payload'->>'documentId' = ${id}`,
            ),
            // Never delete a leased/running job row mid-flight: its handler's
            // subsequent inserts would hit FK errors and its putObject bytes
            // become orphans the purge already passed. A running job for a
            // 30-day-old test doc is rare, but deleting it is the corrupt path.
            ne(jobOutbox.status, "running"),
          ),
        );
      // Leftover OTP rows are keyed by the signing tokens — still readable
      // here, before the recipients cascade.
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

/**
 * Enqueue the next hourly sweep. The idempotency key is the NEXT hour
 * window, so re-entry (worker restarts, a handler retry) never stacks jobs.
 */
export async function enqueueReminderSweep(dbx: DbOrTx, now: Date = new Date()): Promise<void> {
  const nextWindow = Math.floor(now.getTime() / HOUR_MS) + 1;
  await enqueueJob(
    dbx,
    "reminder.sweep",
    {},
    { runAt: new Date(now.getTime() + HOUR_MS), idempotencyKey: `reminder.sweep:${nextWindow}` },
  );
}

/** The weekly reconciliation tick — same windowed-key shape, week-sized window. */
export async function enqueueChainReconcile(dbx: DbOrTx, now: Date = new Date()): Promise<void> {
  const nextWeek = Math.floor(now.getTime() / WEEK_MS) + 1;
  await enqueueJob(
    dbx,
    "chain.reconcile",
    {},
    { runAt: new Date(now.getTime() + WEEK_MS), idempotencyKey: `chain.reconcile:${nextWeek}` },
  );
}

/** The daily purge tick — same windowed-key shape, day-sized window. */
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
 * Worker registration. Both handlers enqueue their NEXT window BEFORE any
 * body runs: a body that fails until its job deads must not break the
 * periodic chain, and the windowed idempotency keys keep retries from
 * stacking sweeps.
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
    // The playground's retention rides the same daily tick (a no-op elsewhere).
    await purgePlaygroundData(db);
  });
  registerHandler("chain.reconcile", async () => {
    await enqueueChainReconcile(db);
    const report = await reconcileChains(db);
    const problems = report.missingObjects.length + report.brokenChains.length;
    if (problems === 0) return;
    // Every problem is already on stderr above; this is the part a human sees.
    // One summary per window, keyed so a handler retry cannot mail twice —
    // and it must not throw, because a failing alert would dead the job and
    // take next week's reconciliation with it if the re-enqueue above had not
    // already happened.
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
