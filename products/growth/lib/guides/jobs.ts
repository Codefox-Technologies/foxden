import { getDb } from "@/lib/db/client";
import type { AreaJob } from "@/lib/jobs/area";
import { deliverGuide } from "./deliver";

export const guideJobs: readonly AreaJob[] = [
  {
    kind: "guides.deliver",
    run: async (payload, job) => {
      await deliverGuide(getDb(), String(payload.requestId), job);
    },
  },
];
