import type { AreaJob } from "@/lib/jobs/area";
import { getDb } from "@/lib/db/client";
import { enqueueStudioTickOnBoot, queueMeetingRuns, runRoutine, runStudioTick } from "./routines";
import { subscribeOnBoot, tellAdmin } from "./subscribe";

export const studioJobs: readonly AreaJob[] = [
  { kind: "studio.tick", run: async (_payload, job) => void (await runStudioTick(getDb(), job.id)), boot: (db) => enqueueStudioTickOnBoot(db) },
  {
    kind: "studio.routine_run",
    run: async (payload) =>
      void (await runRoutine(getDb(), {
        routineId: String(payload.routineId),
        trigger: payload.trigger === "meeting" || payload.trigger === "person" ? payload.trigger : "schedule",
        slot: String(payload.slot),
        ...(typeof payload.meetingId === "string" ? { meetingId: payload.meetingId } : {}),
        ...(typeof payload.meetingTitle === "string" ? { meetingTitle: payload.meetingTitle } : {}),
      })),
  },
  {
    kind: "studio.meeting_ended",
    run: async (payload) => void (await queueMeetingRuns(getDb(), String(payload.meetingId), typeof payload.endedAt === "string" ? new Date(payload.endedAt) : null)),
  },
  { kind: "studio.subscribe", run: async () => void (await tellAdmin(getDb())), boot: async (db) => void (await subscribeOnBoot(db, new Date())) },
];
