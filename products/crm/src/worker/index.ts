import { hostname } from "node:os";
import { createJobWorker } from "@codefox/shared/jobs/worker.ts";
import { businessDateString, businessWallClock, morningDigestClock } from "@/common/business-days";
import { features } from "@/config/env";
import { db, sql } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import { enqueueJob, FENNEC_LEASE_SECONDS, fennecOutbox } from "@/modules/jobs/service";
import { dispatchJob } from "./handlers";
import { startMcpProducer } from "./mcp-producer";
import { startSuiteEventsProducer } from "./suite-events-producer";

/**
 * Worker process: leases jobs from the durable outbox (SKIP LOCKED)
 * and self-schedules the recurring jobs — SLA/overdue scan, sequence
 * tick, nightly deal-health — through idempotency-keyed enqueues, so
 * running several workers stays safe.
 *
 * The loop and the batch heartbeat are the suite's shared worker
 * (`@codefox/shared/jobs/worker.ts`); this file keeps what is Fennec's: the
 * recurring enqueues, the MCP producer beside the loop, and the shutdown grace.
 */

const workerId = `${hostname()}:${process.pid}`;

// Held so shutdown can wait for the dispatch loop instead of exiting under it.
let loopDone: Promise<void> | undefined;
// Independent lifecycle for the MCP audit-rail producer loop — the job
// dispatcher and the MCP producer share the process but not their tick
// cadences, so a slow admin POST cannot back the job worker up.
const mcpProducerAbort = new AbortController();
const mcpProducerDone = startMcpProducer(mcpProducerAbort.signal).catch((err) => {
  console.error("[mcp-producer] fatal:", err);
});
// The suite event feed's flush loop, on the same terms.
const suiteEventsAbort = new AbortController();
const suiteEventsDone = startSuiteEventsProducer(suiteEventsAbort.signal).catch((err) => {
  console.error("[suite-events] fatal:", err);
});

/** Enqueue recurring jobs with time-bucketed idempotency keys. */
async function scheduleRecurring(): Promise<void> {
  const now = new Date();

  const fiveMinBucket = Math.floor(now.getTime() / (5 * 60_000));
  await enqueueJob(db, "sla.scan", {}, { idempotencyKey: `sla-scan:${fiveMinBucket}` });

  // Task reminder pop-ups (an hour / 15 min before, and at the due time) — the
  // scan itself decides which window each due task has just crossed into.
  await enqueueJob(db, "task.reminders", {}, { idempotencyKey: `task-reminders:${fiveMinBucket}` });

  // Codefox Admin manages people (PEOPLE_MANAGED_BY=admin): the role it grants
  // reaches users.role here, as well as at the person's next sign-in.
  if (features.peopleFromAdmin()) {
    await enqueueJob(db, "people.sync_from_admin", {}, { idempotencyKey: `people-sync:${fiveMinBucket}` });
  }

  const tenMinBucket = Math.floor(now.getTime() / (10 * 60_000));
  await enqueueJob(db, "sequence.tick", {}, { idempotencyKey: `seq-tick:${tenMinBucket}` });

  // Transcription self-heal, hourly: re-drive any recent connected call whose
  // recording never became a transcript because its transcribe job died (a long
  // call that timed out, a transient STT/network outage) — so a dead job recovers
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

  // The acquisition module's own work. `acquisition.cleanup` below is
  // deliberately NOT in here — see its comment.
  if (features.module("acquisition")) {
    await enqueueJob(
      db,
      "acquisition.release_queued",
      {},
      { idempotencyKey: `acquisition-release:${tenMinBucket}` },
    );
    await enqueueJob(
      db,
      "acquisition.health_scan",
      {},
      { idempotencyKey: `acquisition-health:${fiveMinBucket}` },
    );
  }

  const dateStr = businessDateString();

  // The bell keeps ninety days; once a day, what is older goes.
  await enqueueJob(db, "notifications.sweep", {}, { idempotencyKey: `notifications-sweep:${dateStr}` });

  // Morning task digest an hour before the working day starts — one pop-up per
  // rep listing the tasks they have due today.
  await enqueueJob(
    db,
    "task.digest",
    { date: dateStr },
    { idempotencyKey: `task-digest:${dateStr}`, runAt: businessWallClock(dateStr, morningDigestClock()) },
  );

  // Nightly deal-health at 02:00 on the business clock.
  const todayTwoAmUtc = businessWallClock(dateStr, "02:00").getTime();
  await enqueueJob(
    db,
    "deal_health.nightly",
    { date: dateStr },
    { idempotencyKey: `deal-health:${dateStr}`, runAt: new Date(todayTwoAmUtc) },
  );

  // Nightly forecast snapshot at 01:30 on the business clock — locks the current forecast so
  // the forecast-error report (brief §18) has something to measure against.
  const todayForecastUtc = businessWallClock(dateStr, "01:30").getTime();
  await enqueueJob(
    db,
    "forecast.snapshot",
    { date: dateStr },
    { idempotencyKey: `forecast-snapshot:${dateStr}`, runAt: new Date(todayForecastUtc) },
  );

  // Nightly Claude team-insights narrative at 02:15 on the business clock — after the
  // forecast snapshot, so the summary reflects the freshest numbers. Gated:
  // it is a paid LLM call for a page the instance 404s.
  if (features.module("insights")) {
    const todayNarrativeUtc = businessWallClock(dateStr, "02:15").getTime();
    await enqueueJob(
      db,
      "insights.team_narrative",
      { date: dateStr },
      { idempotencyKey: `team-narrative:${dateStr}`, runAt: new Date(todayNarrativeUtc) },
    );
  }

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
  // will never be reviewed and the screen that could delete it is 404 — so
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

const worker = createJobWorker({
  outbox: fennecOutbox,
  dispatch: dispatchJob,
  leaseSeconds: FENNEC_LEASE_SECONDS,
  // Well under the ten-minute lease. Every job still waiting in the batch is
  // renewed too, so one queued behind a long transcription is never reaped.
  heartbeatMs: 3 * 60_000,
  reapEveryMs: 60_000,
  beforeCycle: async () => {
    // The business clock may be the instance's own row rather than the box's
    // variable; a settings read keeps it current before any date is worked out.
    await getSettings(db);
    await scheduleRecurring();
  },
});

// How long a deploy's SIGTERM waits for the job already inside dispatchJob.
// The old hard exit on a 2s timer killed it outright — a 6-minute transcription
// lost all its work and its lease sat held until the reaper found it. 90s covers
// every job but a transcription near its own ceiling; the cap is what stops a
// wedged job from holding the container open indefinitely. `stop_grace_period`
// on the worker service in both compose files is what makes the window real —
// Docker's default is 10s, which would SIGKILL mid-drain and leave the pool
// open, so the two values have to move together.
const SHUTDOWN_GRACE_MS = 90_000;

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  // A second signal means "I meant it" — the default SIGINT handler is
  // overridden, so without this a Ctrl-C during a long job would sit through the
  // whole grace window with no way to hurry it.
  if (shuttingDown) {
    console.warn(`[worker] second ${signal}, exiting now`);
    process.exit(1);
  }
  shuttingDown = true;
  console.log(`[worker] ${signal} received, draining...`);
  worker.stop();
  mcpProducerAbort.abort();
  await mcpProducerDone;
  suiteEventsAbort.abort();
  await suiteEventsDone;
  if (loopDone) {
    let graceTimer: NodeJS.Timeout | undefined;
    await Promise.race([
      loopDone,
      new Promise<void>((r) => {
        graceTimer = setTimeout(() => {
          console.warn(`[worker] job still running after ${SHUTDOWN_GRACE_MS}ms, exiting anyway`);
          r();
        }, SHUTDOWN_GRACE_MS);
      }),
    ]);
    clearTimeout(graceTimer);
  }
  await sql.end({ timeout: 5 });
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

loopDone = worker.loop(db, workerId).catch((err) => {
  console.error("[worker] fatal:", err);
  process.exit(1);
});
