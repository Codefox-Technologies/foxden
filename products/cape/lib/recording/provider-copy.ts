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
 * Deletes the provider's copy only when ours still exists, is fsynced and still hashes to what the import recorded,
 * the segment imported (never `pending` or `failed`: the provider's may be the only copy), its recording is not under
 * legal hold, and it is this instance's alone. An outage voicemail needs `outage_routed_here`: on a shared account
 * the recording can be another instance's only copy. Eligibility is re-read in a leased decision that locks the row
 * and records the attempt before the request. A kept row backs off, so rows that can never be deleted cannot starve
 * newer ones. A 404 is "already gone".
 */
export interface ProviderCopyReport { deleted: number; absent: number; kept: number; failed: number }

/** An explicit `after-import` the driver cannot honour is refused at boot, never ignored. */
export function providerCopyDeletion(setting: "off" | "after-import" | undefined, deleteRecording: DeleteRecording | undefined): DeleteRecording | undefined {
  if (setting === "off") return undefined;
  if (setting === "after-import" && !deleteRecording) throw new Error("provider_recording_delete_unsupported");
  return deleteRecording;
}

const ELIGIBLE = sql`s.provider_deleted_at IS NULL AND s.deleted_at IS NULL AND s.import_state IN ('imported', 'attribution_suspect', 'quarantined')
  AND s.storage_key IS NOT NULL AND s.sha256 IS NOT NULL AND r.legal_hold = 'no'
  AND (r.policy_version <> ${OUTAGE_POLICY_VERSION} OR s.outage_routed_here IS TRUE)`;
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
    // Eligibility is re-read under the recording's lock, and the attempt recorded, before the request.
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

/** `count`: false where the attempt was already recorded. */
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
