import { unlink } from "node:fs/promises";
import path from "node:path";
import { eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { recordingSegments } from "@/lib/db/schema/recordings";
import { DEFAULT_RETENTION_DAYS, lockRecordingPolicy } from "@/lib/admin/recording-policy";
import { announceNoteCleared } from "@/lib/suite-events/calls";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";

/**
 * `now()`, not `clock_timestamp()`: a volatile bound cannot be an index condition, and the read would walk the whole
 * index.
 */
const earliestDue = sql`now() - LEAST(${DEFAULT_RETENTION_DAYS}, COALESCE((SELECT min(retention_days) FROM recording_policies),
  ${DEFAULT_RETENTION_DAYS})) * interval '1 day'`;

/**
 * Never a segment still importing, an `attribution_suspect` one, or one under legal hold. The file goes first: if the
 * commit then fails, the next pass finds the same row and the unlink is idempotent, so a row can never say "deleted"
 * while its audio survives.
 */
export interface RetentionReport { deleted: number; skipped: number }

export async function sweepRecordingRetention(owner: EngineLease, opts: { storageDir: string; limit?: number; stopped?: () => boolean }): Promise<RetentionReport> {
  const report: RetentionReport = { deleted: 0, skipped: 0 };
  const due = await db.execute<{ id: string }>(sql`
    SELECT s.id FROM recording_segments s JOIN recordings r ON r.id = s.recording_id JOIN interactions i ON i.id = r.interaction_id
    LEFT JOIN recording_policies p ON p.tenant_id = i.tenant_id
    WHERE s.deleted_at IS NULL AND s.storage_key IS NOT NULL AND s.import_state IN ('imported', 'quarantined') AND r.legal_hold = 'no'
      -- Review M8: through recording_segments_kept_age_idx (0068) — only segments past the shortest retention in force.
      AND s.created_at <= ${earliestDue}
      AND s.created_at + COALESCE(p.retention_days, ${DEFAULT_RETENTION_DAYS}) * interval '1 day' <= clock_timestamp()
    ORDER BY s.created_at LIMIT ${opts.limit ?? 200}`);
  const root = path.resolve(opts.storageDir);
  for (const { id } of due) {
    if (opts.stopped?.()) break;
    const done = await decide(owner, async d => {
      // Both locks are held through the unlink and the row update. The re-read below is a fresh statement, so it sees
      // whatever those writers committed first.
      const [owned] = await d.tx.execute<{ tenant_id: string; recording_id: string }>(sql`SELECT i.tenant_id, s.recording_id
        FROM recording_segments s JOIN recordings r ON r.id = s.recording_id JOIN interactions i ON i.id = r.interaction_id WHERE s.id = ${id}`);
      if (!owned) return false;
      await lockRecordingPolicy(d.tx, owned.tenant_id);
      await d.tx.execute(sql`SELECT 1 FROM recordings WHERE id = ${owned.recording_id} FOR SHARE`);
      const [row] = await d.tx.execute<{ storage_key: string | null; recording_id: string; tenant_id: string; client_id: string; interaction_id: string;
        retention_days: number; sha256: string | null; due: boolean }>(sql`
        SELECT s.storage_key, s.recording_id, i.tenant_id, i.client_id, i.id AS interaction_id, s.sha256,
          COALESCE(p.retention_days, ${DEFAULT_RETENTION_DAYS}) AS retention_days,
          (s.deleted_at IS NULL AND s.storage_key IS NOT NULL AND s.import_state IN ('imported', 'quarantined') AND r.legal_hold = 'no'
            AND s.created_at + COALESCE(p.retention_days, ${DEFAULT_RETENTION_DAYS}) * interval '1 day' <= clock_timestamp()) AS due
        FROM recording_segments s JOIN recordings r ON r.id = s.recording_id JOIN interactions i ON i.id = r.interaction_id
        LEFT JOIN recording_policies p ON p.tenant_id = i.tenant_id
        WHERE s.id = ${id} FOR UPDATE OF s`);
      if (!row?.due || !row.storage_key) return false;
      const file = path.resolve(root, row.storage_key);
      // A key that escapes the store is never followed; the row is left for a person.
      if (!file.startsWith(root + path.sep)) return false;
      try { await unlink(file); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      await d.tx.update(recordingSegments).set({ storageKey: null, deletedAt: sql`clock_timestamp()`, deletedReason: "retention" })
        .where(eq(recordingSegments.id, id));
      // A transcript lives exactly as long as its recording: its text goes in this same decision.
      await d.tx.execute(sql`UPDATE transcripts SET channels = NULL, deleted_at = clock_timestamp(), deleted_reason = 'retention'
        WHERE segment_id = ${id} AND deleted_at IS NULL`);
      // The summary goes with its audio: the text, the hint, the follow-up and the model's flags are derived personal data.
      // The row, model and prompt stay.
      await d.tx.execute(sql`UPDATE call_analyses SET summary = NULL, follow_up = NULL, suggested_outcome = NULL, outcome_confidence = NULL, flags = '{}',
        deleted_at = clock_timestamp(), deleted_reason = 'retention' WHERE segment_id = ${id} AND deleted_at IS NULL`);
      // AI work still waiting on this audio ends here: excluded `audio_deleted`, its generation bumped, so a request
      // already in flight can neither send the other channel nor keep what comes back.
      const cancelled = await d.tx.execute<{ segment_id: string }>(sql`UPDATE call_ai SET state = 'excluded', excluded_reason = 'audio_deleted',
        failure_code = NULL, ownership_generation = ownership_generation + 1, updated_at = clock_timestamp()
        WHERE segment_id = ${id} AND state IN ('queued', 'transcribing', 'analysing') RETURNING segment_id`);
      if (cancelled.length) await d.event("ai.excluded", { recordingId: row.recording_id, segmentId: id, reason: "audio_deleted" },
        { tenantId: row.tenant_id, clientId: row.client_id, interactionId: row.interaction_id });
      await d.event("recording.deleted", { recordingId: row.recording_id, segmentId: id, reason: "retention", retentionDays: Number(row.retention_days),
        sha256: row.sha256 }, { tenantId: row.tenant_id, clientId: row.client_id, interactionId: row.interaction_id });
      return true;
    });
    if (done) report.deleted++; else report.skipped++;
  }
  return report;
}

/**
 * Takes no lease: holding the engine-lease row while reading every kept note would cost the engine its lease. Each
 * batch re-checks its own tenant's days and legal hold. A customer call whose note goes is told to the suite as
 * deleted in the same transaction, so Library's copy goes with it.
 */
export async function sweepNoteRetention(opts: { batch?: number; limit?: number; stopped?: () => boolean } = {}):
  Promise<{ deleted: number; copies: number }> {
  let deleted = 0, copies = 0;
  for (const copy of NOTE_COPIES) {
    if (opts.stopped?.()) break;
    const cleared = await clearDueCopies(copy, opts);
    if (copy.table === "wrapup_notes") deleted += cleared; else copies += cleared;
  }
  return { deleted, copies };
}

/**
 * The places a note, or the caller's number with it, is copied to. `kept` must be the predicate of its index. A
 * closed callback only: an open one is work still to do. Fennec's `call.completed` keeps its shape, so a later
 * `call.deleted` still finds its org.
 */
interface NoteCopy { table: string; key: string; kept: string; clear: string }
const NOTE_COPIES: NoteCopy[] = [
  { table: "wrapup_notes", key: "event_id", kept: "x.note IS NOT NULL",
    clear: "note = NULL, deleted_at = clock_timestamp(), deleted_reason = 'retention'" },
  { table: "worklist_items", key: "id", kept: "x.done_note IS NOT NULL", clear: "done_note = NULL" },
  { table: "callbacks", key: "id", kept: "x.note IS NOT NULL AND x.state = 'closed'", clear: "note = NULL" },
  { table: "fennec_deliveries", key: "id",
    kept: "x.event_type = 'call.completed' AND (x.body->>'note' IS NOT NULL OR x.body->>'externalNumber' IS NOT NULL)",
    clear: `body = x.body || '{"note": null, "externalNumber": null}'::jsonb` },
];

async function clearDueCopies(copy: NoteCopy, opts: { batch?: number; limit?: number; stopped?: () => boolean }): Promise<number> {
  const batch = opts.batch ?? 500, limit = opts.limit ?? 20_000;
  const table = sql.raw(copy.table), key = sql.raw(copy.key), kept = sql.raw(copy.kept), clear = sql.raw(copy.clear);
  let cleared = 0, seen = 0;
  let after: { at: string; key: string } | null = null;
  while (seen < limit && !opts.stopped?.()) {
    const cursor: SQL = after ? sql`AND (x.created_at, x.${key}) > (${after.at}::timestamptz, ${after.key})` : sql``;
    const row = await db.transaction(async tx => {
      const [batchRow]: { seen: number; cleared: number; last_at: string | null; last_key: string | null; calls: string[] }[] = await tx.execute(sql`
        WITH c AS (SELECT x.${key} AS k, x.created_at FROM ${table} x
            WHERE ${kept} AND x.created_at <= ${earliestDue} ${cursor}
            ORDER BY x.created_at, x.${key} LIMIT ${batch}),
          d AS (UPDATE ${table} x SET ${clear}
            FROM c, interactions i LEFT JOIN recording_policies p ON p.tenant_id = i.tenant_id
            WHERE x.${key} = c.k AND i.id = x.interaction_id AND ${kept}
              AND i.started_at + COALESCE(p.retention_days, ${DEFAULT_RETENTION_DAYS}) * interval '1 day' <= clock_timestamp()
              AND NOT EXISTS (SELECT 1 FROM recordings r WHERE r.interaction_id = i.id AND r.legal_hold <> 'no')
            RETURNING x.interaction_id),
          l AS (SELECT created_at::text AS last_at, k AS last_key FROM c ORDER BY created_at DESC, k DESC LIMIT 1)
        SELECT (SELECT count(*) FROM c)::int AS seen, (SELECT count(*) FROM d)::int AS cleared, l.last_at, l.last_key,
          (SELECT COALESCE(array_agg(DISTINCT d.interaction_id), '{}') FROM d) AS calls
        FROM (SELECT 1) one LEFT JOIN l ON true`);
      // A wrap-up note gone is the call gone for the suite (lib/suite-events/calls.ts), in this batch's transaction.
      if (copy.table === "wrapup_notes") for (const id of batchRow.calls) await announceNoteCleared(tx, id);
      return batchRow;
    });
    cleared += row.cleared;
    seen += row.seen;
    if (row.seen < batch || !row.last_at || !row.last_key) break;
    after = { at: row.last_at, key: row.last_key };
  }
  return cleared;
}
