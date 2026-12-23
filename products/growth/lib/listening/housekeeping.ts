import { lt } from "drizzle-orm";
import { alertFirings, alertPosts } from "@/lib/db/schema";
import type { Housekeeping } from "@/lib/ops/housekeeping";
import { sweepIntakeBatches } from "./sources/bought";
import { sweepAiRuns } from "./ai-runs";
import { sweepNames, sweepRows, sweepWords } from "./sweep";

const DAY_MS = 86_400_000;

export const listeningHousekeeping: readonly Housekeeping[] = [
  { name: "listening: authors' names past their time", run: sweepNames },
  { name: "listening: words past their time", run: sweepWords },
  { name: "listening: mentions past the keeping period", run: sweepRows },
  { name: "listening: AI runs past 400 days", run: sweepAiRuns },
  // No alerts are made any more, but a firing may carry a person's words, so it still ages out.
  {
    name: "listening: alerts fired past 400 days",
    run: async (db, now) => (await db.delete(alertFirings).where(lt(alertFirings.at, new Date(now.getTime() - 400 * DAY_MS))).returning({ id: alertFirings.id })).length,
  },
  {
    name: "listening: alerts waiting for a post past a day",
    run: async (db, now) => (await db.delete(alertPosts).where(lt(alertPosts.queuedAt, new Date(now.getTime() - DAY_MS))).returning({ id: alertPosts.firingId })).length,
  },
  { name: "listening: providers' batches past their keeping", run: sweepIntakeBatches },

];
