import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { logAccess } from "@/lib/admin/access-log";

/**
 * A released recording is never sent to AI: its pause is still not placed, so `judge` refuses it. One transaction
 * with the access-log row.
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
