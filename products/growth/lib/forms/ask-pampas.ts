import type { DbOrTx } from "@/lib/db/client";
import { enqueueJob } from "@/lib/jobs/service";

/**
 * In a file of its own so the pages, the blog and the sites can ask without importing the forms area. Never in a
 * person's request.
 */

export async function requestPampasSync(dbx: DbOrTx, why: string): Promise<void> {
  await enqueueJob(dbx, "forms.pampas_sync_now", {}, { idempotencyKey: `forms.pampas_sync_now:${why}` });
}

/**
 * Pampas lets a form be framed only by the origins it was last told, so a new place would show an empty frame until
 * the next turn.
 */
export const placeShowsForms = (dbx: DbOrTx, place: string): Promise<void> => requestPampasSync(dbx, `place:${place}:${Date.now()}`);
