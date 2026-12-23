import { getDb } from "@/lib/db/client";
import { deliverFennecTasks } from "./fennec-tasks";
import type { AreaJob } from "@/lib/jobs/area";
import { enqueueJob } from "@/lib/jobs/service";
import { advanceDue } from "./engine/advance";
import { runCheck } from "./engine/check";
import { runScan } from "./engine/scan";
import { enqueueJourneysTickOnBoot, runJourneysTick } from "./engine/tick";

export const journeysJobs: readonly AreaJob[] = [
  { kind: "journeys.tick", run: async (_payload, job) => void (await runJourneysTick(getDb(), job.id)), boot: enqueueJourneysTickOnBoot },
  {
    kind: "journey.scan",
    run: (payload) =>
      runScan(getDb(), String(payload.journeyId), new Date(), {
        after: typeof payload.after === "string" ? payload.after : null,
        ...(typeof payload.at === "string" && typeof payload.seq === "string" ? { at: payload.at, seq: payload.seq } : {}),
        ...(typeof payload.chain === "string" ? { chain: payload.chain } : {}),
      }),
  },
  {
    kind: "journeys.advance",
    run: async (_payload, job) => {
      const ran = await advanceDue(getDb(), new Date());
      if (ran.more) await enqueueJob(getDb(), "journeys.advance", {}, { idempotencyKey: `journeys.advance:after:${job.id}` });
    },
  },
  { kind: "journey.check", run: async (payload) => void (await runCheck(getDb(), String(payload.journeyId), new Date())) },
  { kind: "journeys.fennec_tasks", run: async () => void (await deliverFennecTasks(getDb(), new Date())) },
];
