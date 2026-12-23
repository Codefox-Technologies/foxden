import { getDb } from "@/lib/db/client";
import type { AreaJob } from "@/lib/jobs/area";
import { enqueueChainOnBoot, enqueueJob } from "@/lib/jobs/service";
import { checkAdAccount } from "./accounts";
import { collectConversions } from "./collect";
import { queueDueSends, sendConversions } from "./send";
import { readAccountSpend } from "./spend";
import { costsFromSpend } from "./spend-costs";
import { removeDestination, removePeople, runPaidTick, syncDestination, type SyncWhy } from "./sync";

const WHY: readonly SyncWhy[] = ["release", "daily", "asked", "removal", "remake"];
export const paidJobs: readonly AreaJob[] = [
  { kind: "paid.tick", run: async (_payload, job) => void (await runPaidTick(getDb(), job.id)), boot: (db) => enqueueChainOnBoot(db, "paid.tick", "paid.tick:boot") },
  {
    kind: "paid.audience_sync",
    run: async (p) => void (await syncDestination(getDb(), String(p.audienceId), String(p.accountId), WHY.includes(p.why as SyncWhy) ? (p.why as SyncWhy) : "asked")),
  },
  { kind: "paid.audience_remove_people", run: async (p) => void (await removePeople(getDb(), String(p.audienceId), String(p.accountId))) },
  { kind: "paid.audience_remove", run: async (p) => void (await removeDestination(getDb(), String(p.audienceId), String(p.accountId))) },
  { kind: "paid.account_check", run: async (p) => void (await checkAdAccount(getDb(), "system", String(p.accountId))) },
  {
    kind: "paid.conversions_collect",
    run: async () => {
      // What was collected and is due goes at once, not at the next tick.
      await collectConversions(getDb());
      await queueDueSends(getDb(), new Date());
    },
  },
  { kind: "paid.conversions_send", run: async (p) => void (await sendConversions(getDb(), String(p.accountId))) },
  {
    kind: "paid.spend_read",
    run: async (p) =>
      void (await readAccountSpend(getDb(), String(p.accountId), new Date(), {
        ...(typeof p.from === "string" ? { from: p.from } : {}),
        ...(typeof p.to === "string" ? { to: p.to } : {}),
        after: typeof p.after === "string" ? p.after : null,
        pending: p.pending === true,
      })),
  },
  // Safe to run twice, and with no spend at all.
  {
    kind: "paid.spend_costs",
    run: async (p) => void (await costsFromSpend(getDb(), typeof p.accountId === "string" ? { accountId: p.accountId } : {})),
    boot: async (db) => void (await enqueueJob(db, "paid.spend_costs", {}, { idempotencyKey: `paid.spend_costs:boot:${new Date().toISOString().slice(0, 16)}` })),
  },
];
