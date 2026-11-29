import { and, eq, inArray, isNotNull, isNull, lt, ne, notExists, or, sql as dsql, type SQL } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { deleteAiRunsCiting } from "@/lib/ai/runs";
import { db, type DbOrTx } from "@/lib/db/client";
import {
  deletionLedger,
  deliveries,
  exports as exportsTable,
  files,
  forms,
  instanceSettings,
  otpChallenges,
  recipients,
  respondentSessions,
  responses,
  uploadSessions,
} from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { purgeExpiredHandoffs } from "@/lib/uploads/handoff";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { bumpResponsesRevision } from "@/lib/responses/revision";
import { tombstoneResponse } from "@/lib/responses/rights";
import { deleteObject } from "@/lib/storage";
import { NOTIFICATION_RETENTION_DAYS, sweepNotifications } from "@/lib/notifications/service";
import { sweepUnusedAssets } from "@/lib/forms/assets";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
/** Files on a still-live draft are purged after this (§10). */
export const DRAFT_FILE_TTL_MS = 72 * HOUR_MS;
/** A respondent-deleted response stays restorable this long, then hard-deletes (§10). */
export const TOMBSTONE_GRACE_MS = 30 * DAY_MS;
/** Per-step row cap per run — the hourly cadence absorbs any backlog. */
export const SWEEP_BATCH = 500;
/** An export still pending or failed this long after it was asked for is never coming; the sweep drops it. */
export const STALE_EXPORT_MS = 7 * DAY_MS;
/**
 * How long an automated erasure waits for its `response.deleted` deliveries to
 * leave `pending` before the hard delete goes anyway (the FK cascade then
 * takes a delivery still queued with the row).
 */
export const DELETE_SIGNAL_WAIT_MS = DAY_MS;

/**
 * Boot-enqueue guard (the `maintenance.purge_test` pattern): one live
 * retention chain at a time; the daily boot key dedupes racing boots while
 * still letting a fresh boot recover from a dead prior-day job.
 */
export async function enqueueRetentionOnBoot(
  dbx: DbOrTx = db,
  now = new Date(),
): Promise<void> {
  await enqueueChainOnBoot(dbx, "maintenance.retention", `maintenance.retention:boot:${now.toISOString().slice(0, 10)}`);
}

/** What one committed step hands back for post-commit byte deletion. */
type StepResult = { count: number; keys: string[] };
const NOTHING: StepResult = { count: 0, keys: [] };

/**
 * Post-commit, best-effort byte deletion. For FILE storage keys the `-p`
 * re-encode sibling goes too — a purge racing `file.process` can leave the
 * re-encoded bytes beside the original key (a key already ending in `-p`
 * IS the re-encode; nothing extra beside it). A failure here leaves only
 * unreachable objects whose keys the committed ledger rows record.
 */
export async function purgeBytes(keys: string[], fileSiblings: boolean): Promise<void> {
  const targets = keys.flatMap((k) => (fileSiblings && !k.endsWith("-p") ? [k, `${k}-p`] : [k]));
  await Promise.all(targets.map((k) => deleteObject(k).catch(() => {})));
}

/**
 * Shared hard-delete for responses (retention + tombstone sweeps; AI-run
 * bodies join here in their owning plan): one `kind response` ledger row per
 * response carrying its unpurged file keys (a purged file's erasure was
 * already ledgered when it was purged), then DELETE — FK cascade takes
 * answers, files, sessions, and response_revisions (revisions carry no
 * ledger row of their own: they ride the response's). Recipients addressed
 * by the batch keep their rows — status and timestamps remain for counts —
 * but lose email/name/prefill with the response. Returns the keys for the
 * caller's post-commit byte deletion.
 */
export async function hardDeleteResponses(
  tx: DbOrTx,
  rows: Array<{ id: string; formId: string }>,
  reason: "retention" | "tombstone" | "test_purge",
  now: Date,
): Promise<string[]> {
  void now; // ledger createdAt is DB-side; kept for parity with the sweep signatures
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const fileRows = await tx
    .select({ responseId: files.responseId, storageKey: files.storageKey })
    .from(files)
    .where(and(inArray(files.responseId, ids), isNull(files.purgedAt)));
  const keysByResponse = new Map<string, string[]>();
  for (const f of fileRows) {
    const keys = keysByResponse.get(f.responseId) ?? [];
    keys.push(f.storageKey);
    keysByResponse.set(f.responseId, keys);
  }
  const addressed = await tx
    .select({ recipientId: responses.recipientId })
    .from(responses)
    .where(and(inArray(responses.id, ids), isNotNull(responses.recipientId)));
  const recipientIds = [...new Set(addressed.map((r) => r.recipientId as string))];
  // Nulling fires when ANY of the recipient's responses hard-deletes: a
  // non-single-use recipient with a newer draft still in flight loses
  // OTP/reminder capability by design (§10's letter — every failure mode
  // degrades to the same uniform 404s).
  // A test purge is not an erasure of anyone's data: a test-mode draft from a real
  // recipient ages out, and the recipient keeps their address and prefill.
  if (recipientIds.length > 0 && reason !== "test_purge") {
    await tx
      .update(recipients)
      .set({ email: null, name: null, prefill: {} })
      .where(inArray(recipients.id, recipientIds));
  }
  await tx.insert(deletionLedger).values(rows.map((r) => ({
    id: newId("led"),
    kind: "response",
    targetId: r.id,
    formId: r.formId,
    reason,
    storageKeys: keysByResponse.get(r.id) ?? [],
  })));
  await deleteAiRunsCiting(tx, rows.map((r) => r.id));
  await bumpResponsesRevision(tx, rows.map((r) => r.formId));
  await tx.delete(responses).where(inArray(responses.id, ids));
  return fileRows.map((f) => f.storageKey);
}

/**
 * Automated erasure (retention, test purge) of the responses `where` matches,
 * emitting what a manual delete emits. A submitted response is first
 * tombstoned through the manual delete's own core (`tombstoneResponse`:
 * `response.delete` audit, pending deliveries cancelled, `response.deleted`
 * emitted, the form's ready exports dropped) and hard-deleted once no
 * `response.deleted` delivery of it is still pending: at once when no
 * destination wants the event, else on a later run, since a delivery reads the
 * row and the FK cascade would erase one still queued. DELETE_SIGNAL_WAIT_MS
 * caps the wait. A response already tombstoned emitted when it was, and a
 * draft never reached a destination, so both go without a second signal.
 * Returns the hard-deleted count and the keys for post-commit byte deletion.
 */
export async function eraseResponses(
  tx: DbOrTx,
  where: SQL,
  reason: "retention" | "test_purge",
  now: Date,
  /** Rows per call; null for none (the daily test purge has always taken every match). */
  limit: number | null = SWEEP_BATCH,
): Promise<{ count: number; keys: string[] }> {
  const capped = <Q extends { limit(n: number): Q }>(q: Q): Q => (limit === null ? q : q.limit(limit));
  const live = await capped(tx
    .select({ id: responses.id, formId: responses.formId, suspectedSpam: responses.suspectedSpam })
    .from(responses)
    .where(and(where, isNull(responses.deletedAt), ne(responses.status, "draft")))
    .$dynamic());
  const exportKeys: string[] = [];
  for (const r of live) exportKeys.push(...(await tombstoneResponse(tx, r, { type: "system" }, now, { reason })).exportKeys);
  const signalPending = tx
    .select({ one: dsql`1` })
    .from(deliveries)
    .where(and(eq(deliveries.responseId, responses.id), eq(deliveries.event, "response.deleted"), eq(deliveries.status, "pending")));
  const ready = await capped(tx
    .select({ id: responses.id, formId: responses.formId })
    .from(responses)
    .where(and(where, or(
      eq(responses.status, "draft"),
      and(isNotNull(responses.deletedAt), or(lt(responses.deletedAt, new Date(now.getTime() - DELETE_SIGNAL_WAIT_MS)), notExists(signalPending))),
    )))
    .$dynamic());
  return { count: ready.length, keys: [...(await hardDeleteResponses(tx, ready, reason, now)), ...exportKeys] };
}

/**
 * Hourly retention sweep (§10). Eleven steps, EACH its own transaction and
 * EACH capped at SWEEP_BATCH rows; every erasure writes its deletion_ledger
 * rows INSIDE the erasing transaction (ids and storage keys only — never
 * content or filenames), and storage bytes are deleted only AFTER that
 * commit, best-effort. One `system.retention_sweep` audit per run when any
 * count is nonzero; the +1h successor is enqueued before the first step,
 * so a run that fails (or a worker that dies under it) cannot end the chain.
 *
 * The drafts step runs BEFORE the draft-files step so a draft dying of old
 * age ledgers ONE `kind draft` row aggregating its file keys — were the
 * per-file step to run first it would strip those files individually (any
 * draft past the instance retention window is also past the 72 h file TTL)
 * and the draft's own ledger row could never carry its keys.
 */
export async function runRetentionSweep(
  jobId: string,
  now = new Date(),
): Promise<Record<string, number>> {
  await enqueueNextRun(db, "maintenance.retention", jobId, new Date(now.getTime() + HOUR_MS));
  const counts: Record<string, number> = {};
  const note = (key: string, r: StepResult) => {
    if (r.count > 0) counts[key] = r.count;
  };

  // 1. Expired incomplete upload sessions (§10: partial sessions sweep after
  //    their TTL). Part keys run part-0…next_part INCLUSIVE — an accepting tx
  //    that died between putObject and commit leaves an object one past the
  //    counted index. The deterministic destKey rides along too: a complete
  //    that died between assembly and its DB tx leaves the assembled bytes
  //    at `files/{responseId}/{sessionId}` with no files row (no `-p`
  //    sibling can exist — file.process is enqueued by the row insert that
  //    never happened). deleteObject is a no-op for keys never written.
  {
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const rows = await tx
        .select({ id: uploadSessions.id, responseId: uploadSessions.responseId, nextPart: uploadSessions.nextPart, formId: responses.formId })
        .from(uploadSessions)
        .innerJoin(responses, eq(uploadSessions.responseId, responses.id))
        .where(and(isNull(uploadSessions.completedAt), lt(uploadSessions.expiresAt, now)))
        .limit(SWEEP_BATCH);
      if (rows.length === 0) return NOTHING;
      const ledger = rows.map((s) => ({
        id: newId("led"),
        kind: "upload_session",
        targetId: s.id,
        formId: s.formId,
        reason: "session_expiry",
        storageKeys: [
          ...Array.from({ length: s.nextPart + 1 }, (_, n) => `uploads/${s.id}/part-${n}`),
          `files/${s.responseId}/${s.id}`,
        ],
      }));
      await tx.insert(deletionLedger).values(ledger);
      await tx.delete(uploadSessions).where(inArray(uploadSessions.id, rows.map((s) => s.id)));
      return { count: rows.length, keys: ledger.flatMap((l) => l.storageKeys) };
    });
    note("sessions", step);
    await purgeBytes(step.keys, false);
  }

  // 1b. Phone signature handoffs past their ten-minute TTL (migration 0012).
  //     Inline bytes, no storage keys — a plain delete.
  {
    const n = await purgeExpiredHandoffs(now);
    if (n > 0) counts.handoffs = n;
  }

  // 2. Abandoned drafts past the instance draft-retention window: one ledger
  //    row per draft with its unpurged file keys aggregated, then DELETE —
  //    cascade takes answers, files, and sessions.
  {
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const [settings] = await tx
        .select({ days: instanceSettings.draftRetentionDays })
        .from(instanceSettings)
        .limit(1);
      const cutoff = new Date(now.getTime() - (settings?.days ?? 30) * DAY_MS);
      const rows = await tx
        .select({ id: responses.id, formId: responses.formId })
        .from(responses)
        .where(and(eq(responses.status, "draft"), lt(responses.updatedAt, cutoff)))
        .limit(SWEEP_BATCH);
      if (rows.length === 0) return NOTHING;
      const fileRows = await tx
        .select({ responseId: files.responseId, storageKey: files.storageKey })
        .from(files)
        .where(and(inArray(files.responseId, rows.map((r) => r.id)), isNull(files.purgedAt)));
      const keysByResponse = new Map<string, string[]>();
      for (const f of fileRows) {
        const keys = keysByResponse.get(f.responseId) ?? [];
        keys.push(f.storageKey);
        keysByResponse.set(f.responseId, keys);
      }
      await tx.insert(deletionLedger).values(rows.map((r) => ({
        id: newId("led"),
        kind: "draft",
        targetId: r.id,
        formId: r.formId,
        reason: "draft_expiry",
        storageKeys: keysByResponse.get(r.id) ?? [],
      })));
      await tx.delete(responses).where(inArray(responses.id, rows.map((r) => r.id)));
      return { count: rows.length, keys: fileRows.map((f) => f.storageKey) };
    });
    note("drafts", step);
    await purgeBytes(step.keys, true);
  }

  // 3. Files on still-live drafts older than the 72 h file TTL: the file rows
  //    go, the draft SURVIVES (§10) — submit's referenced-file filter
  //    (ruling 6) absorbs the dangling answer ids.
  {
    const cutoff = new Date(now.getTime() - DRAFT_FILE_TTL_MS);
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const rows = await tx
        .select({ id: files.id, storageKey: files.storageKey, formId: responses.formId })
        .from(files)
        .innerJoin(responses, eq(files.responseId, responses.id))
        .where(and(eq(responses.status, "draft"), lt(responses.updatedAt, cutoff), isNull(files.purgedAt)))
        .limit(SWEEP_BATCH);
      if (rows.length === 0) return NOTHING;
      await tx.insert(deletionLedger).values(rows.map((f) => ({
        id: newId("led"),
        kind: "file",
        targetId: f.id,
        formId: f.formId,
        reason: "draft_expiry",
        storageKeys: [f.storageKey],
      })));
      await tx.delete(files).where(inArray(files.id, rows.map((f) => f.id)));
      return { count: rows.length, keys: rows.map((f) => f.storageKey) };
    });
    note("draftFiles", step);
    await purgeBytes(step.keys, true);
  }

  // 4. Ready exports past their retention stamp, and exports still pending or
  //    failed STALE_EXPORT_MS after they were asked for: row and csv object go.
  {
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const rows = await tx
        .select({ id: exportsTable.id, formId: exportsTable.formId, storageKey: exportsTable.storageKey })
        .from(exportsTable)
        .where(or(
          and(eq(exportsTable.status, "ready"), lt(exportsTable.retentionAt, now)),
          and(inArray(exportsTable.status, ["pending", "failed"]), lt(exportsTable.createdAt, new Date(now.getTime() - STALE_EXPORT_MS))),
        ))
        .limit(SWEEP_BATCH);
      if (rows.length === 0) return NOTHING;
      await tx.insert(deletionLedger).values(rows.map((e) => ({
        id: newId("led"),
        kind: "export",
        targetId: e.id,
        formId: e.formId,
        reason: "export_retention",
        storageKeys: e.storageKey === null ? [] : [e.storageKey],
      })));
      await tx.delete(exportsTable).where(inArray(exportsTable.id, rows.map((e) => e.id)));
      return { count: rows.length, keys: rows.flatMap((e) => (e.storageKey === null ? [] : [e.storageKey])) };
    });
    note("exports", step);
    await purgeBytes(step.keys, false);
  }

  // 5. Files past their submit-stamped retention_at: bytes go but the row
  //    SURVIVES with purged_at set — the `{ expired: true, name, size }` view.
  {
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const rows = await tx
        .select({ id: files.id, storageKey: files.storageKey, formId: responses.formId })
        .from(files)
        .innerJoin(responses, eq(files.responseId, responses.id))
        .where(and(lt(files.retentionAt, now), isNull(files.purgedAt)))
        .limit(SWEEP_BATCH);
      if (rows.length === 0) return NOTHING;
      await tx.insert(deletionLedger).values(rows.map((f) => ({
        id: newId("led"),
        kind: "file",
        targetId: f.id,
        formId: f.formId,
        reason: "retention",
        storageKeys: [f.storageKey],
      })));
      await tx.update(files).set({ purgedAt: now }).where(inArray(files.id, rows.map((f) => f.id)));
      return { count: rows.length, keys: rows.map((f) => f.storageKey) };
    });
    note("files", step);
    await purgeBytes(step.keys, true);
  }

  // 6. Responses past their form's retention.responseDays (null = keep,
  //    sweep nothing), erased as a manual delete is (`eraseResponses`). A
  //    tombstone past the window goes too: retention does not wait out its grace.
  {
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const retentionForms = await tx
        .select({ id: forms.id, settings: forms.settings })
        .from(forms)
        .where(dsql`(${forms.settings} #>> '{retention,responseDays}') is not null`);
      let count = 0;
      const keys: string[] = [];
      for (const form of retentionForms) {
        const days = form.settings.retention?.responseDays;
        if (days == null) continue; // json filter should exclude these; belt and braces
        const cutoff = new Date(now.getTime() - days * DAY_MS);
        const erased = await eraseResponses(tx, and(
          eq(responses.formId, form.id),
          inArray(responses.status, ["submitted", "edited"]),
          lt(responses.submittedAt, cutoff),
        )!, "retention", now);
        keys.push(...erased.keys);
        count += erased.count;
      }
      return { count, keys };
    });
    note("responses", step);
    await purgeBytes(step.keys, true);
  }

  // 7. Tombstones past the 30-day grace: the hard delete the rights-delete
  //    tombstone deferred (that flow ledgers nothing — this is where the
  //    erasure is recorded).
  {
    const cutoff = new Date(now.getTime() - TOMBSTONE_GRACE_MS);
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const rows = await tx
        .select({ id: responses.id, formId: responses.formId })
        .from(responses)
        .where(lt(responses.deletedAt, cutoff))
        .limit(SWEEP_BATCH);
      if (rows.length === 0) return NOTHING;
      return { count: rows.length, keys: await hardDeleteResponses(tx, rows, "tombstone", now) };
    });
    note("tombstones", step);
    await purgeBytes(step.keys, true);
  }

  // 8. Respondent sessions a day past expiry or revocation — auth state, no
  //    content, no storage keys, so no ledger (ruling 11).
  {
    const cutoff = new Date(now.getTime() - DAY_MS);
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const rows = await tx
        .select({ id: respondentSessions.id })
        .from(respondentSessions)
        .where(or(lt(respondentSessions.expiresAt, cutoff), lt(respondentSessions.revokedAt, cutoff)))
        .limit(SWEEP_BATCH);
      if (rows.length === 0) return NOTHING;
      await tx.delete(respondentSessions).where(inArray(respondentSessions.id, rows.map((r) => r.id)));
      return { count: rows.length, keys: [] };
    });
    note("respondentSessions", step);
  }

  // 9. OTP challenges older than 24 h. The 6/24 h issue cap is a COUNT over
  //    the last 24 h of rows — deleting ONLY past that window is what keeps
  //    the count exact. No ledger: short-lived auth state (ruling 11).
  {
    const cutoff = new Date(now.getTime() - DAY_MS);
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const rows = await tx
        .select({ id: otpChallenges.id })
        .from(otpChallenges)
        .where(lt(otpChallenges.issuedAt, cutoff))
        .limit(SWEEP_BATCH);
      if (rows.length === 0) return NOTHING;
      await tx.delete(otpChallenges).where(inArray(otpChallenges.id, rows.map((r) => r.id)));
      return { count: rows.length, keys: [] };
    });
    note("otpChallenges", step);
  }

  // 10. Recipients past their expires_at still awaiting a submission flip to
  //     'expired' — a status flip, not an erasure: no ledger. updated_at
  //     moves to `now`, which restarts the purge clock below (§10: the
  //     form's clock runs from expiresAt or the last status change).
  {
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const rows = await tx
        .select({ id: recipients.id })
        .from(recipients)
        .where(and(
          lt(recipients.expiresAt, now),
          inArray(recipients.status, ["created", "sent", "opened", "started"]),
        ))
        .limit(SWEEP_BATCH);
      if (rows.length === 0) return NOTHING;
      await tx
        .update(recipients)
        .set({ status: "expired", updatedAt: now })
        .where(inArray(recipients.id, rows.map((r) => r.id)));
      return { count: rows.length, keys: [] };
    });
    note("recipientsExpired", step);
  }

  // 11. Recipients past the owning form's responseDays (null = keep), aged
  //     from the later of expires_at and updated_at (§10). One `kind
  //     recipient` ledger row each — ids only, no storage keys — then
  //     DELETE: sessions and challenges FK-cascade, responses.recipient_id
  //     SET NULLs while the response rows stay on their own clock.
  {
    const step = await db.transaction(async (tx): Promise<StepResult> => {
      const retentionForms = await tx
        .select({ id: forms.id, settings: forms.settings })
        .from(forms)
        .where(dsql`(${forms.settings} #>> '{retention,responseDays}') is not null`);
      let count = 0;
      for (const form of retentionForms) {
        const days = form.settings.retention?.responseDays;
        if (days == null) continue; // json filter should exclude these; belt and braces
        const cutoff = new Date(now.getTime() - days * DAY_MS);
        const rows = await tx
          .select({ id: recipients.id })
          .from(recipients)
          .where(and(
            eq(recipients.formId, form.id),
            dsql`greatest(coalesce(${recipients.expiresAt}, 'epoch'::timestamptz), ${recipients.updatedAt}) < ${cutoff.toISOString()}::timestamptz`,
          ))
          .limit(SWEEP_BATCH);
        if (rows.length === 0) continue;
        await tx.insert(deletionLedger).values(rows.map((r) => ({
          id: newId("led"),
          kind: "recipient",
          targetId: r.id,
          formId: form.id,
          reason: "retention",
          storageKeys: [],
        })));
        await tx.delete(recipients).where(inArray(recipients.id, rows.map((r) => r.id)));
        count += rows.length;
      }
      return { count, keys: [] };
    });
    note("recipientsPurged", step);
  }

  // 12. Bell rows past their retention, read or not. Derived convenience that
  //     names no one (migration 0017), so no ledger.
  note("notifications", { count: await sweepNotifications(db, new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * DAY_MS)), keys: [] });

  // 13. Builder images no definition uses, or whose form is gone (migration 0020). Admin-chosen artwork, no
  //     respondent data, so no ledger.
  note("formAssets", { count: await sweepUnusedAssets(now), keys: [] });

  if (Object.keys(counts).length > 0) {
    await writeAudit(db, { actor: { type: "system" }, action: "system.retention_sweep", meta: counts });
  }
  return counts;
}
