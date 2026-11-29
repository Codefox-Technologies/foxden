import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { recordingSegments } from "@/lib/db/schema/recordings";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { driverConfig } from "@/lib/driver/config";
import type { DeleteRecording } from "@/lib/driver/types";
import { syncFile } from "./durable";
import { OUTAGE_POLICY_VERSION } from "./outage";

/**
 * Telnyx slice 7 (DR §5 row 7, §6 question 8): delete the provider's copy of a
 * recording once Cape's own copy is imported and verified.
 *
 * FOUNDER'S RULING, (DR §6 question 8, option 1): Telnyx's copy is
 * deleted after Cape's verified import, except under legal hold — so our
 * retention (0014) is the only retention. `CAPE_PROVIDER_RECORDING_DELETE`
 * unset means exactly that wherever the driver can delete
 * (`providerCopyDeletion`); an explicit `off` still turns it off. Off,
 * Telnyx keeps every recording for its default year.
 *
 * A segment's provider copy is deleted only when ALL of:
 *  - it imported (`imported`, or `attribution_suspect` — RC-5 keeps that audio,
 *    and we hold it — or `quarantined`, stage 5d review I5: held for review
 *    because a sensitive-details pause could not be placed in it, so its
 *    provider copy is exactly what must not outlive ours, and we hold it
 *    verified): never `pending` or `failed`, where the provider's may be the
 *    only copy there is;
 *  - our copy still exists and still hashes to the SHA-256 the import
 *    recorded — re-read from storage on every pass, so a lost or altered file
 *    keeps the provider's copy;
 *  - its recording is not under legal hold (`03` §3.9: no copy of held audio
 *    is destroyed while the hold stands, ours or the provider's);
 *  - it is bound to a provider recording of this instance's driver;
 *  - it is this instance's alone: a recording it planned itself, or (decision
 *    D23, founder) an outage voicemail whose call the provider's
 *    own records prove was routed to this instance (`outage_routed_here`,
 *    `lib/driver/telnyx/outage.ts`). Review EB B4 is why the proof: outage
 *    recovery imports a fallback recording because the call was to one of our
 *    numbers, not because we answered it, and on a Telnyx account shared with
 *    another instance it can be that instance's only copy. An outage
 *    voicemail without the proof (`OUTAGE_POLICY_VERSION`, not proven, or
 *    imported before 0022) keeps Telnyx's copy.
 *
 * Review EA, before this may be turned on:
 *  - B4: our copy is DURABLE — fsynced, file and directory, at import
 *    (`writeFileDurably`) and again here (`syncFile`) before the provider is
 *    asked, so a host crash cannot take the only remaining copy out of the
 *    page cache;
 *  - B5: eligibility is re-read in a leased decision that locks the recording
 *    row (as retention's DI A3 does) immediately before the request — the
 *    legal hold, the import state, our key and hash — and that decision
 *    records the attempt first (`provider_delete_attempted_at`): the in-flight
 *    marker a legal-hold writer can see, since the request itself (up to its
 *    timeout) cannot be held inside a decision without stalling the engine;
 *  - B3: every kept or failed row records its attempt and is retried only
 *    after 2^attempts minutes (at most a day), least-tried first, so rows that
 *    can never be deleted cannot starve newer ones; each is surfaced as
 *    `recording.provider_copy_kept` with its reason.
 *
 * The provider is asked, then a second decision records the result
 * (`provider_deleted_at`, `recording.provider_copy_deleted`). A 404 is "already
 * gone" and is recorded the same way; a failure is retried after its back-off,
 * so a commit lost after the provider deleted it is a 404 next time. Runs
 * beside the tick (provider requests, file reads), one segment at a time, at
 * most `limit` a pass.
 */
export interface ProviderCopyReport { deleted: number; absent: number; kept: number; failed: number }

/**
 * The deletion this instance runs, from `CAPE_PROVIDER_RECORDING_DELETE` and
 * the driver's own delete (the founder's ruling). Unset: on
 * (`after-import`) where the driver can delete — Telnyx, and Twilio since
 * Twilio parity — and off where it cannot. `off`: off. An explicit
 * `after-import` the driver cannot honour is refused at boot, never ignored.
 */
export function providerCopyDeletion(setting: "off" | "after-import" | undefined, deleteRecording: DeleteRecording | undefined): DeleteRecording | undefined {
  if (setting === "off") return undefined;
  if (setting === "after-import" && !deleteRecording) throw new Error("provider_recording_delete_unsupported");
  return deleteRecording;
}

const ELIGIBLE = sql`s.provider_deleted_at IS NULL AND s.deleted_at IS NULL AND s.import_state IN ('imported', 'attribution_suspect', 'quarantined')
  AND s.storage_key IS NOT NULL AND s.sha256 IS NOT NULL AND r.legal_hold = 'no'
  AND (r.policy_version <> ${OUTAGE_POLICY_VERSION} OR s.outage_routed_here IS TRUE)`;
/** B3: 2^attempts minutes after the last attempt, at most a day. */
const BACKED_OFF = sql`(s.provider_delete_attempted_at IS NULL
  OR s.provider_delete_attempted_at + LEAST(power(2, s.provider_delete_attempts), 1440) * interval '1 minute' <= clock_timestamp())`;
type KeptReason = "local_copy_missing" | "local_copy_mismatch" | "local_copy_unsyncable" | "provider_error";

export async function deleteProviderCopies(owner: EngineLease, opts: { deleteRecording: DeleteRecording; storageDir: string; limit?: number;
  stopped?: () => boolean }): Promise<ProviderCopyReport> {
  const report: ProviderCopyReport = { deleted: 0, absent: 0, kept: 0, failed: 0 };
  const due = await db.execute<{ id: string; storage_key: string; sha256: string; provider_scope: string; provider_id: string }>(sql`
    SELECT s.id, s.storage_key, s.sha256, b.provider_scope, b.provider_id
    FROM recording_segments s JOIN recordings r ON r.id = s.recording_id
    JOIN adapter_bindings b ON b.our_kind = 'recording_segment' AND b.our_id = s.id AND b.driver = ${driverConfig().id}
    WHERE ${ELIGIBLE} AND ${BACKED_OFF}
    ORDER BY s.provider_delete_attempts, s.created_at LIMIT ${opts.limit ?? 20}`);
  const root = path.resolve(opts.storageDir);
  for (const row of due) {
    if (opts.stopped?.()) break;
    // Ours first: present, inside the store, the bytes the import verified, and on disk.
    const file = path.resolve(root, row.storage_key);
    let ours: string | null = null;
    if (file.startsWith(root + path.sep)) {
      try { ours = createHash("sha256").update(await readFile(file)).digest("hex"); } catch { ours = null; }
    }
    if (ours !== row.sha256) { await keep(owner, row.id, ours === null ? "local_copy_missing" : "local_copy_mismatch", null); report.kept++; continue; }
    try { await syncFile(file); }
    catch (error) { await keep(owner, row.id, "local_copy_unsyncable", messageOf(error)); report.kept++; continue; }
    // B5: re-read eligibility under the recording's lock and record the attempt, then (only then) ask.
    const go = await decide(owner, async d => {
      const [owned] = await d.tx.execute<{ recording_id: string }>(sql`SELECT recording_id FROM recording_segments WHERE id = ${row.id}`);
      if (!owned) return false;
      await d.tx.execute(sql`SELECT 1 FROM recordings WHERE id = ${owned.recording_id} FOR SHARE`);
      const [still] = await d.tx.execute<{ ok: boolean }>(sql`SELECT (${ELIGIBLE} AND s.storage_key = ${row.storage_key} AND s.sha256 = ${row.sha256}) AS ok
        FROM recording_segments s JOIN recordings r ON r.id = s.recording_id WHERE s.id = ${row.id} FOR UPDATE OF s`);
      if (!still?.ok) return false;
      await d.tx.update(recordingSegments).set({ providerDeleteAttempts: sql`${recordingSegments.providerDeleteAttempts} + 1`,
        providerDeleteAttemptedAt: sql`clock_timestamp()` }).where(eq(recordingSegments.id, row.id));
      return true;
    });
    if (!go) { report.kept++; continue; }
    let result: "deleted" | "absent";
    try { result = await opts.deleteRecording({ scope: row.provider_scope, id: row.provider_id }); }
    catch (error) { await keep(owner, row.id, "provider_error", messageOf(error), false); report.failed++; continue; }
    const recorded = await decide(owner, async d => {
      const [segment] = await d.tx.select().from(recordingSegments).where(eq(recordingSegments.id, row.id)).for("update");
      if (!segment || segment.providerDeletedAt) return false;
      await d.tx.update(recordingSegments).set({ providerDeletedAt: sql`clock_timestamp()` }).where(eq(recordingSegments.id, row.id));
      const scope = await scopeOf(d.tx, segment.recordingId);
      await d.event("recording.provider_copy_deleted", { recordingId: scope.recording_id, segmentId: row.id, providerRecordingId: row.provider_id,
        provider: driverConfig().id, result, sha256: row.sha256 }, { tenantId: scope.tenant_id, clientId: scope.client_id, interactionId: scope.interaction_id });
      return true;
    });
    if (recorded) report[result]++;
  }
  return report;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);

async function scopeOf(tx: Tx, recordingId: string) {
  const [scope] = await tx.execute<{ recording_id: string; tenant_id: string; client_id: string; interaction_id: string }>(sql`
    SELECT r.id AS recording_id, i.tenant_id, i.client_id, i.id AS interaction_id FROM recordings r JOIN interactions i ON i.id = r.interaction_id
    WHERE r.id = ${recordingId}`);
  return scope;
}

/** B3: the provider's copy stays this pass — recorded (the back-off) and surfaced. `count`: false where the attempt was already recorded. */
async function keep(owner: EngineLease, segmentId: string, reason: KeptReason, error: string | null, count = true): Promise<void> {
  await decide(owner, async d => {
    const [segment] = await d.tx.select().from(recordingSegments).where(eq(recordingSegments.id, segmentId)).for("update");
    if (!segment || segment.providerDeletedAt) return;
    const [updated] = count ? await d.tx.update(recordingSegments).set({ providerDeleteAttempts: sql`${recordingSegments.providerDeleteAttempts} + 1`,
      providerDeleteAttemptedAt: sql`clock_timestamp()` }).where(eq(recordingSegments.id, segmentId)).returning() : [segment];
    const scope = await scopeOf(d.tx, segment.recordingId);
    await d.event("recording.provider_copy_kept", { recordingId: scope.recording_id, segmentId, reason, attempts: updated.providerDeleteAttempts,
      ...(error ? { error } : {}) }, { tenantId: scope.tenant_id, clientId: scope.client_id, interactionId: scope.interaction_id });
  });
}
