import { and, eq, lt } from "drizzle-orm";
import type { Housekeeping } from "@/lib/ops/housekeeping";
import { studioAiCalls, studioDrafts, studioRuns } from "@/lib/db/schema";
import { sweepReleases } from "./corsac/releases";

/** Discarded drafts hold what the model wrote from material, so they go after 90 days. */
export const DISCARDED_DRAFTS_KEPT_DAYS = 90;
export const ROUTINE_RUNS_KEPT_DAYS = 400;
export const AI_CALLS_KEPT_DAYS = 2;
const DAY_MS = 86_400_000;

export const studioHousekeeping: readonly Housekeeping[] = [
  {
    name: "studio.discarded_drafts",
    run: async (db, now) =>
      (await db.delete(studioDrafts).where(and(eq(studioDrafts.state, "discarded"), lt(studioDrafts.discardedAt, new Date(now.getTime() - DISCARDED_DRAFTS_KEPT_DAYS * DAY_MS)))).returning({ id: studioDrafts.id })).length,
  },
  {
    name: "studio.ai_calls",
    run: async (db, now) => (await db.delete(studioAiCalls).where(lt(studioAiCalls.at, new Date(now.getTime() - AI_CALLS_KEPT_DAYS * DAY_MS))).returning({ id: studioAiCalls.id })).length,
  },
  {
    name: "studio.routine_runs",
    run: async (db, now) => (await db.delete(studioRuns).where(lt(studioRuns.startedAt, new Date(now.getTime() - ROUTINE_RUNS_KEPT_DAYS * DAY_MS))).returning({ id: studioRuns.id })).length,
  },
  {
    // A release request whose testimonial is gone: no foreign key holds it.
    name: "studio.orphan_releases",
    run: async (db) => sweepReleases(db),
  },
];

