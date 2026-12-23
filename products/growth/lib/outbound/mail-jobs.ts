import { and, eq, isNull, lte, or } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { outreachMailboxes } from "@/lib/db/schema";
import type { AreaJob } from "@/lib/jobs/area";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { makeDay } from "./allowance";
import { checkDueOutreachDomains } from "./domains";
import { sortReply } from "./ai/sort";
import { runMailboxSync, startMailboxSyncs } from "./engine/sync";
import { mailboxProvider, pauseMailboxesFor, tellAboutMailbox } from "./mailboxes";
import { OutreachMailError } from "./mail/provider";
import { utcDay } from "./ramp";

/**
 * A day's cap is fixed from the ramp when its row is made, at 00:05 UTC. A refused sign-in pauses the mailbox; a
 * provider that could not be asked changes nothing.
 */

const DAY_MS = 86_400_000;
export const CHECK_EVERY_MS = 15 * 60_000;

export function nextRampRun(now: Date): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 5);
  return new Date(today > now.getTime() ? today : today + DAY_MS);
}

export async function makeTodaysRows(db: Db, now: Date = new Date()): Promise<number> {
  const day = utcDay(now);
  const live = await db.select({ id: outreachMailboxes.id }).from(outreachMailboxes).where(and(eq(outreachMailboxes.state, "active"), isNull(outreachMailboxes.removedAt)));
  for (const m of live) await makeDay(db, m.id, day);
  return live.length;
}

export async function runRampDaily(db: Db, jobId: string, now: Date = new Date()): Promise<number> {
  await enqueueNextRun(db, "outbound.ramp_daily", jobId, nextRampRun(now));
  return makeTodaysRows(db, now);
}

/** A refused sign-in pauses it. Answers how many were asked. */
export async function checkIdleMailboxes(db: Db, now: Date = new Date()): Promise<number> {
  const idle = await db
    .select({ id: outreachMailboxes.id, address: outreachMailboxes.address, provider: outreachMailboxes.provider, ownerId: outreachMailboxes.ownerId, secretBox: outreachMailboxes.secretBox })
    .from(outreachMailboxes)
    .where(and(eq(outreachMailboxes.state, "active"), isNull(outreachMailboxes.removedAt), or(isNull(outreachMailboxes.syncedAt), lte(outreachMailboxes.syncedAt, new Date(now.getTime() - DAY_MS)))));
  for (const m of idle) {
    const provider = mailboxProvider(m);
    if (!provider) continue;
    try {
      await provider.verify();
    } catch (err) {
      if (!(err instanceof OutreachMailError) || (err.failure !== "login" && err.failure !== "setup")) continue;
      await db.transaction(async (tx) => {
        await tx.update(outreachMailboxes).set({ syncError: err.message.slice(0, 300) }).where(eq(outreachMailboxes.id, m.id));
        if ((await pauseMailboxesFor(tx, { mailboxId: m.id }, "connection", now)) === 0) await tellAboutMailbox(tx, m, `${m.address} could not sign in`, err.message.slice(0, 300));
      });
    }
  }
  return idle.length;
}

export async function runCheckDaily(db: Db, jobId: string, now: Date = new Date()): Promise<void> {
  await enqueueNextRun(db, "outbound.check_daily", jobId, new Date(now.getTime() + CHECK_EVERY_MS));
  await checkDueOutreachDomains(db, now);
  await checkIdleMailboxes(db, now);
}

export const outboundMailJobs: readonly AreaJob[] = [
  {
    kind: "outbound.sort_reply",
    run: async (payload) => void (typeof payload.message_id === "string" ? await sortReply(getDb(), payload.message_id) : null),
  },
  {
    kind: "outbound.mailbox_sync",
    run: async (payload, job) => void (await runMailboxSync(getDb(), payload, job)),
    boot: (db) => startMailboxSyncs(db),
  },
  {
    kind: "outbound.ramp_daily",
    run: async (_payload, job) => void (await runRampDaily(getDb(), job.id)),
    boot: (db) => enqueueChainOnBoot(db, "outbound.ramp_daily", `outbound.ramp_daily:boot:${new Date().toISOString().slice(0, 16)}`),
  },
  {
    kind: "outbound.check_daily",
    run: async (_payload, job) => runCheckDaily(getDb(), job.id),
    boot: (db) => enqueueChainOnBoot(db, "outbound.check_daily", `outbound.check_daily:boot:${new Date().toISOString().slice(0, 16)}`),
  },
];
