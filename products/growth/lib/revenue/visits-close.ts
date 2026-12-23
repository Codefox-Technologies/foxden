import { getDb, type Db } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { writeClickTouches, writeVisitTouches } from "./touches";
import { closeIdleVisits } from "./visits";

export const VISITS_CLOSE_EVERY_MS = 5 * 60_000;

export async function runVisitsClose(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await enqueueNextRun(db, "revenue.visits_close", jobId, new Date(now.getTime() + VISITS_CLOSE_EVERY_MS));
  await closeIdleVisits(db, now);
  await writeClickTouches(db);
  await writeVisitTouches(db);
}

export async function enqueueVisitsCloseOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "revenue.visits_close", `revenue.visits_close:boot:${new Date().toISOString().slice(0, 16)}`);
}
