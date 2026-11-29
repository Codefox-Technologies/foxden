import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { logAccess } from "@/lib/admin/access-log";

/**
 * Stage 5d review I5: Release from review. A recording is held for review (`quarantined`) when a sensitive-details pause
 * could not be placed in it — card or ID audio may be in it — and only admins can play it. An admin who has listened
 * may release it: it then has normal access (`imported`: the call's agent and leads can play it) and keeps its retention.
 * It is never sent to AI: its pause is still not placed, so `judge` refuses it (`pause_not_found`), and nothing queues it.
 * One transaction: the segment row (locked, still quarantined, not deleted), who/when/why on it, and the access-log row
 * — which says whether the call recorded during one of its pauses (`undone`, re-review M-2).
 */
export async function releaseFromReview(actor: { userId: string; req: Request }, tenantId: string, segmentId: string, reason: string): Promise<"released" | "not_found" | "not_held"> {
  return db.transaction(async tx => {
    const [row] = await tx.execute<{ import_state: string; deleted: boolean; undone: boolean }>(sql`SELECT s.import_state, s.deleted_at IS NOT NULL AS deleted,
      EXISTS (SELECT 1 FROM recording_pauses p WHERE p.segment_id = s.id AND NOT p.withdrawn AND p.undone_at IS NOT NULL) AS undone
      FROM recording_segments s JOIN recordings r ON r.id = s.recording_id JOIN interactions i ON i.id = r.interaction_id
      WHERE s.id = ${segmentId} AND i.tenant_id = ${tenantId} FOR UPDATE OF s`);
    if (!row) return "not_found";
    if (row.import_state !== "quarantined" || row.deleted) return "not_held";
    await tx.execute(sql`UPDATE recording_segments SET import_state = 'imported', released_at = clock_timestamp(), released_by = ${actor.userId},
      release_reason = ${reason} WHERE id = ${segmentId}`);
    await logAccess(tx, { userId: actor.userId, action: "admin.recording.release", subject: `recording:${segmentId}`, req: actor.req,
      detail: { from: "quarantined", to: "imported", reason, undone: row.undone === true } });
    return "released";
  });
}
