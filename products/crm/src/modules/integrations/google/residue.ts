import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { googleSyncedItems } from "@/db/schema";
import { deleteActivity, writeAudit } from "@/modules/activities/service";

/**
 * Deletes the timeline entry and keeps the ledger row with a null pointer: the tombstone `shouldRerecord`
 * reads, so the sync never writes the message back. Returns the ids actually retracted; one already
 * retracted, or that the service refuses to delete, is skipped.
 */
export async function retractSyncedEmails(
  tx: DbOrTx,
  ledgerIds: string[],
  /** Null for the operator script. */
  actorUserId: string | null,
): Promise<string[]> {
  if (ledgerIds.length === 0) return [];
  const rows = await tx
    .select({ id: googleSyncedItems.id, activityId: googleSyncedItems.activityId })
    .from(googleSyncedItems)
    .where(
      and(
        eq(googleSyncedItems.itemKind, "email"),
        isNotNull(googleSyncedItems.activityId),
        inArray(googleSyncedItems.id, ledgerIds),
      ),
    );

  const done: string[] = [];
  for (const row of rows) {
    // `deleteActivity` nulls the ledger pointer, so this writes the same tombstone as the timeline's own
    // delete button.
    const deleted = await deleteActivity(tx, row.activityId!);
    if (!deleted) continue;
    await writeAudit(tx, {
      actorUserId,
      action: "gmail_sync.retracted",
      entityType: "google_synced_item",
      entityId: row.id,
      before: { activityId: row.activityId, title: deleted.title },
    });
    done.push(row.id);
  }
  return done;
}
