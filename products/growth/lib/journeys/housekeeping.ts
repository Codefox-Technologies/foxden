import { and, eq, lt } from "drizzle-orm";
import type { Housekeeping } from "@/lib/ops/housekeeping";
import { fennecDealStageEntries, journeyFennecTasks } from "@/lib/db/schema";

/** "Moved to a stage in the last N days" reads at most 365 days back, so deal stage entries are kept longer than that. */
export const STAGE_ENTRIES_KEPT_DAYS = 400;
export const SENT_TASKS_KEPT_DAYS = 90;
const DAY_MS = 86_400_000;

export const journeysHousekeeping: readonly Housekeeping[] = [
  {
    name: "journeys.stage_entries",
    run: async (db, now) =>
      (await db.delete(fennecDealStageEntries).where(lt(fennecDealStageEntries.seenAt, new Date(now.getTime() - STAGE_ENTRIES_KEPT_DAYS * DAY_MS))).returning({ id: fennecDealStageEntries.id })).length,
  },
  {
    name: "journeys.sent_tasks",
    run: async (db, now) =>
      (await db.delete(journeyFennecTasks).where(and(eq(journeyFennecTasks.state, "sent"), lt(journeyFennecTasks.sentAt, new Date(now.getTime() - SENT_TASKS_KEPT_DAYS * DAY_MS)))).returning({ id: journeyFennecTasks.id })).length,
  },
];
