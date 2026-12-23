import { createJobWorker } from "@codefox/shared/jobs/worker.ts";
import { businessDateString, businessWallClock, morningDigestClock } from "@/common/business-days";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { endSequences } from "@/modules/sequences/ended";
import { settleDocumentsHome } from "@/modules/library/events";
import { getSettings } from "@/modules/settings/registry";
import { enqueueJob, FENNEC_LEASE_SECONDS, fennecOutbox } from "@/modules/jobs/service";
import { dispatchJob } from "./handlers";
import { startAccountsProducer } from "./accounts-producer";
import { startMcpProducer } from "./mcp-producer";
import { startSuiteEventsProducer } from "./suite-events-producer";

/**
 * Fennec's job worker, wherever it runs: its own process (`./index.ts`, the `worker` container and Fennec's app
 * container through scripts/run-app-and-worker.mjs) or inside the web app's process (`./in-server.ts`, the suite
 * container). It leases jobs from the durable outbox (SKIP LOCKED) and self-schedules the recurring jobs (SLA and
 * overdue scan, nightly deal-health) through idempotency-keyed enqueues, so running several workers
 * stays safe.
 *
 * The loop and the batch heartbeat are the suite's shared worker (`@codefox/shared/jobs/worker.ts`); this file keeps
 * what is Fennec's: the recurring enqueues, the MCP producer beside the loop (the audit rail's outbox flush; the tools
 * themselves are a route of the app), the suite event feed's flush, and the drain.
 */

/** Enqueue recurring jobs with time-bucketed idempotency keys. */
export async function scheduleRecurring(): Promise<void> {
  const now = new Date();

  const fiveMinBucket = Math.floor(now.getTime() / (5 * 60_000));
  await enqueueJob(db, "sla.scan", {}, { idempotencyKey: `sla-scan:${fiveMinBucket}` });

  // Task reminder pop-ups (an hour / 15 min before, and at the due time): the
  // scan itself decides which window each due task has just crossed into.
  await enqueueJob(db, "task.reminders", {}, { idempotencyKey: `task-reminders:${fiveMinBucket}` });

  // Codefox Admin manages people (PEOPLE_MANAGED_BY=admin): the role it grants
  // reaches users.role here, as well as at the person's next sign-in.
  if (features.peopleFromAdmin()) {
    await enqueueJob(db, "people.sync_from_admin", {}, { idempotencyKey: `people-sync:${fiveMinBucket}` });
  }

  const tenMinBucket = Math.floor(now.getTime() / (10 * 60_000));

  // Transcription self-heal, hourly: re-drive any recent connected call whose
  // recording never became a transcript because its transcribe job died (a long
  // call that timed out, a transient STT/network outage), so a dead job recovers
  // on its own instead of staying silently blank until someone runs the operator
  // script. Bounded (recent window + small batch) inside the job.
  const hourBucket = Math.floor(now.getTime() / (60 * 60_000));
  await enqueueJob(
    db,
    "call.transcribe_backfill",
    {},
    { idempotencyKey: `call-transcribe-backfill:${hourBucket}` },
  );

  // A call to an HQ or direct line, or to a number added to somebody after the
  // call, was stored with nobody; hourly (so also just after a deploy), each is
  // linked to whoever owns the number now. Touches only calls with nobody.
  await enqueueJob(db, "call.relink_unmatched", {}, { idempotencyKey: `call-relink:${hourBucket}` });

  // A CloudTalk push that lands while Fennec restarts is retried for a while, then
  // dropped. Hourly, CloudTalk's own call history files whatever never arrived.
  if (features.cloudtalkWebhook() && features.cloudtalkCall()) {
    await enqueueJob(db, "call.reconcile_cloudtalk", {}, { idempotencyKey: `call-reconcile:${hourBucket}` });
  }

  // The Meetings box's sweep: a discovery meeting four hours past its start
  // with nothing recorded becomes Not recorded, with No-show suggested. Hourly,
  // because an absence has no event to hang off.
  await enqueueJob(db, "lead.rebook_sweep", {}, { idempotencyKey: `rebook-sweep:${hourBucket}` });

  // Gmail/Calendar → timelines, every 10 minutes across all connected reps
  // (no-op when GOOGLE_PROVIDER≠google, under GOOGLE_SIGNIN_ONLY, or with
  // nobody connected).
  await enqueueJob(db, "google.auto_sync", {}, { idempotencyKey: `google-sync:${tenMinBucket}` });
  // Outlook mail and calendar the same way, its own job so a Graph outage and a
  // Google one fail apart (no-op unless MICROSOFT_PROVIDER=microsoft with somebody connected).
  if (features.microsoft()) {
    await enqueueJob(db, "microsoft.auto_sync", {}, { idempotencyKey: `microsoft-sync:${tenMinBucket}` });
  }

  const dateStr = businessDateString();

  // The bell keeps ninety days; once a day, what is older goes.
  await enqueueJob(db, "notifications.sweep", {}, { idempotencyKey: `notifications-sweep:${dateStr}` });

  // Auto-nurture (Bastian, 2026-12-23): once a day, park unanswered leads (only
  // when nurture_auto_enabled) and return the ones whose come-back is due.
  await enqueueJob(db, "lead.nurture_sweep", {}, { idempotencyKey: `nurture-sweep:${dateStr}` });

  // Morning task digest an hour before the working day starts: one pop-up per
  // rep listing the tasks they have due today.
  await enqueueJob(
    db,
    "task.digest",
    { date: dateStr },
    { idempotencyKey: `task-digest:${dateStr}`, runAt: businessWallClock(dateStr, morningDigestClock()) },
  );

  // The dates rules remind of, with the digest: a reminder is for the morning, not for 02:00.
  await enqueueJob(
    db,
    "deal_dates.daily",
    { date: dateStr },
    { idempotencyKey: `deal-dates:${dateStr}`, runAt: businessWallClock(dateStr, morningDigestClock()) },
  );

  // Nightly deal-health at 02:00 on the business clock.
  const todayTwoAmUtc = businessWallClock(dateStr, "02:00").getTime();
  await enqueueJob(
    db,
    "deal_health.nightly",
    { date: dateStr },
    { idempotencyKey: `deal-health:${dateStr}`, runAt: new Date(todayTwoAmUtc) },
  );

  // Nightly team-wide engagement rollup at 02:30 on the business clock.
  const todayEngagementUtc = businessWallClock(dateStr, "02:30").getTime();
  await enqueueJob(
    db,
    "engagement.recompute",
    { date: dateStr },
    { idempotencyKey: `engagement:${dateStr}`, runAt: new Date(todayEngagementUtc) },
  );

  // Paper prepared in Corsac, reconciled with what Corsac says at 03:30: a draft
  // sent or deleted from inside Corsac is otherwise never reported back, and
  // "prepared but never sent" would count papers that were sent. Gated: with
  // no key there is nobody to ask.
  if (features.corsacPaper()) {
    await enqueueJob(
      db,
      "paper.sync",
      { date: dateStr },
      { idempotencyKey: `paper-sync:${dateStr}`, runAt: businessWallClock(dateStr, "03:30") },
    );
    // Every template paper is drawn from, asked of Corsac at 03:45: one it no
    // longer gives the key is told to the admins before a deal fails on it.
    await enqueueJob(
      db,
      "paper.template_check",
      { date: dateStr },
      { idempotencyKey: `paper-template-check:${dateStr}`, runAt: businessWallClock(dateStr, "03:45") },
    );
  }

  // Ungated on purpose, unlike the two acquisition jobs above: this is the
  // retention purge that deletes scraped prospect evidence past its policy's
  // `retention_days`. A module that is switched off is exactly when that data
  // will never be reviewed and the screen that could delete it is 404, so
  // stopping the purge with the module would strand personal data in the
  // database indefinitely.
  const todayThreeAmUtc = businessWallClock(dateStr, "03:00").getTime();
  await enqueueJob(
    db,
    "acquisition.cleanup",
    { date: dateStr },
    { idempotencyKey: `acquisition-cleanup:${dateStr}`, runAt: new Date(todayThreeAmUtc) },
  );
}

let sequencesSettled = false;
let documentsHomeSettled = false;

/** Fennec's job worker: the shared loop with Fennec's lease, heartbeat, reaper and recurring enqueues. */
export function createFennecWorker() {
  return createJobWorker({
    outbox: fennecOutbox,
    dispatch: dispatchJob,
    leaseSeconds: FENNEC_LEASE_SECONDS,
    // Well under the ten-minute lease. Every job still waiting in the batch is
    // renewed too, so one queued behind a long transcription is never reaped.
    heartbeatMs: 3 * 60_000,
    reapEveryMs: 60_000,
    beforeCycle: async () => {
      // Once per start, and again until it has worked: Fennec sends no sequences, so whoever an older build left in
      // one is ended with a line on their record (`modules/sequences/ended.ts`).
      // A failure is logged and tried again next cycle: it never holds the recurring jobs below.
      if (!sequencesSettled) {
        try {
          const done = await endSequences(db);
          sequencesSettled = true;
          if (done) console.log(`[worker] sequences ended: ${done.ended} people here, ${done.handed} kept for a hand-over`);
        } catch (err) {
          console.error("[worker] ending sequences failed", err);
        }
      }
      // The business clock may be the instance's own row rather than the box's
      // variable; a settings read keeps it current before any date is worked out.
      await getSettings(db);
      // Once per start too: client documents live in Library whenever it is connected, so the first start that finds
      // it connected announces the existing clients (`settleDocumentsHome`). Tried again next cycle when it fails.
      if (!documentsHomeSettled) {
        try {
          const announced = await settleDocumentsHome(db);
          documentsHomeSettled = true;
          if (announced) console.log(`[worker] client documents live in Library now: ${announced} companies announced`);
        } catch (err) {
          console.error("[worker] settling where client documents live failed", err);
        }
      }
      await scheduleRecurring();
    },
  });
}

// How long a deploy's SIGTERM waits for the job already inside dispatchJob.
// The old hard exit on a 2s timer killed it outright: a 6-minute transcription
// lost all its work and its lease sat held until the reaper found it. 90s covers
// every job but a transcription near its own ceiling; the cap is what stops a
// wedged job from holding the process open indefinitely. Whatever runs this
// worker must give it that long after SIGTERM: the service's `stop_grace_period`
// (Docker's default 10s would SIGKILL mid-drain and leave the pool open), or the
// suite program's `grace`, so the values have to move together.
export const SHUTDOWN_GRACE_MS = 90_000;

/**
 * The MCP audit rail's producer, the suite event feed's flush and who works on each account (told to Library), each on
 * its own loop: they share the process with the job dispatcher but not their tick cadences, so a slow admin POST cannot
 * back the job worker up. `stop` aborts them and resolves once each has flushed.
 */
export function startProducers(): { stop(): Promise<void> } {
  const mcp = new AbortController();
  const mcpDone = startMcpProducer(mcp.signal).catch((err) => {
    console.error("[mcp-producer] fatal:", err);
  });
  const events = new AbortController();
  const eventsDone = startSuiteEventsProducer(events.signal).catch((err) => {
    console.error("[suite-events] fatal:", err);
  });
  const accounts = new AbortController();
  const accountsDone = startAccountsProducer(accounts.signal).catch((err) => {
    console.error("[library-accounts] fatal:", err);
  });
  return {
    async stop() {
      mcp.abort();
      await mcpDone;
      events.abort();
      await eventsDone;
      accounts.abort();
      await accountsDone;
    },
  };
}

/** `done`, or `ms` later if it has not settled by then (said once in the log). */
export async function drainWithin(done: Promise<unknown>, ms: number = SHUTDOWN_GRACE_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    done.then(() => undefined, () => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.warn(`[worker] job still running after ${ms}ms, exiting anyway`);
        resolve();
      }, ms);
    }),
  ]);
  clearTimeout(timer);
}

