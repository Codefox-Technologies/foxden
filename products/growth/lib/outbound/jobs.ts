import { getDb } from "@/lib/db/client";
import type { AreaJob } from "@/lib/jobs/area";
import { enqueueCapeSyncOnBoot, runCapeSync } from "./engine/cape";
import { sendStep } from "./engine/send";
import { runWhatsAppPass } from "./engine/whatsapp";
import { enqueueOutboundTickOnBoot, runOutboundTick } from "./engine/tick";
import { runHandover } from "./handover";
import { outboundMailJobs } from "./mail-jobs";

export const outboundJobs: readonly AreaJob[] = [
  { kind: "outbound.tick", run: async (_payload, job) => void (await runOutboundTick(getDb(), job.id)), boot: enqueueOutboundTickOnBoot },
  { kind: "outbound.send", run: async (payload) => void (await sendStep(getDb(), String(payload.stepRowId))) },
  {
    kind: "outbound.cape_sync",
    run: async (payload, job) => {
      await runCapeSync(getDb(), payload.once ? null : job.id);
      await runWhatsAppPass(getDb());
    },
    boot: enqueueCapeSyncOnBoot,
  },
  { kind: "outbound.handover", run: async (payload) => void (await runHandover(getDb(), payload)) },
  ...outboundMailJobs,
];
