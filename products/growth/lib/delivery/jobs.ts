import { and, isNull, lte, or, sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { mailServices } from "@/lib/db/schema";
import type { AreaJob } from "@/lib/jobs/area";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { mailboxChainLive, readMailbox } from "./mailbox/read";
import { practiceMailInUse, PRACTICE_REPORTS_EVERY_MS, runPracticeReports } from "./reports/practice-live";
import { checkService } from "./services";

/** Checks send nothing. */
export const SERVICES_CHECK_MS = 5 * 60_000;
const IN_USE_EVERY_MS = 60 * 60_000;
const DAILY_MS = 24 * 60 * 60_000;

export async function runServicesCheck(db: Db, jobId: string, now: Date = new Date()): Promise<number> {
  await enqueueNextRun(db, "delivery.services_check", jobId, new Date(now.getTime() + SERVICES_CHECK_MS));
  const due = await db
    .select({ id: mailServices.id, name: mailServices.name })
    .from(mailServices)
    .where(
      and(
        isNull(mailServices.archivedAt),
        or(
          and(sql`${mailServices.state} = 'resting'`, or(isNull(mailServices.restingUntil), lte(mailServices.restingUntil, now))),
          and(sql`${mailServices.use} IS NOT NULL`, sql`${mailServices.state} IN ('ready', 'unchecked')`, or(isNull(mailServices.checkedAt), lte(mailServices.checkedAt, new Date(now.getTime() - IN_USE_EVERY_MS)))),
          and(sql`${mailServices.state} <> 'resting'`, or(isNull(mailServices.checkedAt), lte(mailServices.checkedAt, new Date(now.getTime() - DAILY_MS)))),
        ),
      ),
    );
  for (const s of due) {
    try {
      await checkService(db, null, s.id, now);
    } catch (err) {
      console.warn(`[delivery] could not check ${s.id}:`, err instanceof Error ? err.message : err);
    }
  }
  return due.length;
}

/**
 * A run with no mailbox set does nothing and keeps the chain. Read now queues a run with `once`, which starts no
 * second chain.
 */
export const MAILBOX_READ_MS = 5 * 60_000;

export async function runMailboxRead(db: Db, payload: Record<string, unknown>, jobId: string, now: Date = new Date()): Promise<void> {
  if (payload.once !== true) await enqueueNextRun(db, "delivery.mailbox_read", jobId, new Date(now.getTime() + MAILBOX_READ_MS));
  await readMailbox(db, now);
}

/** Never queued on a real server, and a chain that finds the practice service gone ends. */
export async function runPracticeReportsJob(db: Db, jobId: string, now: Date = new Date()): Promise<void> {
  if (!(await practiceMailInUse(db))) return;
  await enqueueNextRun(db, "delivery.practice_reports", jobId, new Date(now.getTime() + PRACTICE_REPORTS_EVERY_MS));
  await runPracticeReports(db, now);
}

export const deliveryJobs: readonly AreaJob[] = [
  {
    kind: "delivery.services_check",
    run: async (_payload, job) => void (await runServicesCheck(getDb(), job.id)),
    boot: (db) => enqueueChainOnBoot(db, "delivery.services_check", `delivery.services_check:boot:${new Date().toISOString().slice(0, 16)}`),
  },
  {
    kind: "delivery.mailbox_read",
    run: async (payload, job) => runMailboxRead(getDb(), payload, job.id),
    // A Read now waiting is not the chain.
    boot: async (db) => {
      if (!(await mailboxChainLive(db))) await enqueueJob(db, "delivery.mailbox_read", {}, { idempotencyKey: `delivery.mailbox_read:boot:${new Date().toISOString().slice(0, 16)}` });
    },
  },
  {
    kind: "delivery.practice_reports",
    run: async (_payload, job) => runPracticeReportsJob(getDb(), job.id),
    // A real server never queues it.
    boot: async (db) => {
      if (await practiceMailInUse(db)) await enqueueChainOnBoot(db, "delivery.practice_reports", `delivery.practice_reports:boot:${new Date().toISOString().slice(0, 16)}`);
    },
  },
];
