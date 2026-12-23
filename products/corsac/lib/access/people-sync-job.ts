import { db, type DbOrTx } from "@/lib/db/client";
import { registerHandler } from "@/lib/jobs/handlers";
import { enqueueJob } from "@/lib/jobs/service";
import { peopleFromAdmin, syncPeopleFromAdmin } from "./people-from-admin";

/**
 * The handler enqueues its next window before the body runs, and the windowed key keeps restarts and retries
 * from stacking. Nothing is enqueued while Corsac manages its own people, so switching the key back ends the
 * chain at its next tick.
 */

const WINDOW_MS = 5 * 60_000;

export async function enqueuePeopleSync(dbx: DbOrTx, now: Date = new Date()): Promise<void> {
  if (!peopleFromAdmin()) return;
  const next = Math.floor(now.getTime() / WINDOW_MS) + 1;
  await enqueueJob(
    dbx,
    "people.sync_from_admin",
    {},
    { runAt: new Date(now.getTime() + WINDOW_MS), idempotencyKey: `people.sync_from_admin:${next}` },
  );
}

export function registerPeopleSyncHandler(): void {
  registerHandler("people.sync_from_admin", async () => {
    await enqueuePeopleSync(db);
    const { changed, refused, reactivated } = await syncPeopleFromAdmin(db);
    if (changed + refused + reactivated > 0)
      console.info(`[people] Codefox Admin fold: ${changed} role(s) changed, ${refused} kept, ${reactivated} reactivated`);
  });
}
