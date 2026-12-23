import { getDb } from "@/lib/db/client";
import { enqueueJob } from "@/lib/jobs/service";
import type { SuiteEventHandler } from "@/lib/suite-events/handlers";
import { materialOn } from "./settings";
import { wantedTypes } from "./subscribe";

/** Taken only while material is on. One delivery queues one job, once per event. Ids only. */
export const studioSuiteEventHandlers: readonly SuiteEventHandler[] = [
  {
    type: "arctic.meeting.ended",
    on: materialOn,
    wanted: async (dbx, e) => (await wantedTypes(dbx, e)).includes("arctic.meeting.ended"),
    handle: async (event) => {
      const meetingId = (event.subject as { meetingId: string }).meetingId;
      // The meeting is found by time from there, never read before its title is matched.
      await enqueueJob(getDb(), "studio.meeting_ended", { meetingId, endedAt: event.occurredAt }, { idempotencyKey: `studio.meeting_ended:${event.id}` });
      return { queued: true };
    },
  },
];
