/**
 * The brain in the delivery lane (B1). Every capability's work runs here, as its agent identity,
 * leased like every other job, in the process where the lane already runs: no new service.
 *
 * - `library.deliver.brain.listen`: file a call Arctic sent (B2, lib/brain/listen/file.ts), or a phone call Cape said had
 *   ended (H14), read from Cape first.
 * - `library.deliver.brain.forget`: forget a call Arctic deleted or stopped sharing (lib/brain/listen/forget.ts).
 * - `library.deliver.brain.arctic-calls`: tell Arctic which calls an admin asked for (H3, lib/brain/listen/arctic.ts).
 * - `library.deliver.brain.load`: one run of a load of past calls an admin started (H3, lib/brain/listen/load.ts).
 * - `library.deliver.brain.followup`: draft a follow-up for a room's reader, never sent (B5, lib/brain/followup/draft.ts).
 * - `library.deliver.brain.garden`: tend one space for one period (B3, lib/brain/garden/run.ts).
 * - `library.deliver.brain.page`: keep one space's overview page (H6, lib/brain/page/keep.ts).
 * - Hourly, the brain sweep: calls waiting for a client asked about again or forgotten past their days, the run
 *   log trimmed to each organisation's days, and Arctic told again which calls an admin asked for where its copy
 *   drifted (H3).
 * - Every five minutes, briefings: meetings Fennec knows of starting within the lead time, each briefed in its client
 *   space (B4, lib/brain/brief/upcoming.ts).
 * - Every fifteen minutes, the gardener's schedule: each space whose period has come, enqueued once
 *   (lib/brain/garden/schedule.ts).
 * - Every fifteen minutes, overview pages: each space where a version was sent since its page was last kept, or
 *   where anything changed a day after, queued once (H6, lib/brain/page/keep.ts).
 * - `library.deliver.brain.moment`: one suite event Admin delivered, to the moment that hears it (H11,
 *   lib/brain/moments/dispatch.ts); `library.deliver.brain.suite-events`: tell Admin which events to deliver
 *   (lib/brain/moments/subscribe.ts); `library.deliver.brain.moment-withdraw`: take back a signed copy whose document
 *   is no longer signed (lib/brain/moments/signed.ts). The hourly sweep asks Admin again while anything is on, catches
 *   a document the gate found undone, and drops events kept past 30 days.
 */
import { draftFollowup } from "@/lib/brain/followup/draft";
import { FOLLOWUP_JOB } from "@/lib/brain/followup/trigger";
import { ARCTIC_CALLS_JOB, ARCTIC_WORDS, sweepArcticCalls, tellArcticCalls } from "@/lib/brain/listen/arctic";
import { forgetCall } from "@/lib/brain/listen/forget";
import { LOAD_JOB, runLoadPage } from "@/lib/brain/listen/load";
import { fileCall } from "@/lib/brain/listen/file";
import { FORGET_JOB, LISTEN_JOB } from "@/lib/brain/listen/receive";
import { sweepBriefings } from "@/lib/brain/brief/upcoming";
import { sweepCalls, sweepCapeCalls } from "@/lib/brain/listen/sweep";
import { sweepRuns } from "@/lib/brain/runs";
import { tendSpace } from "@/lib/brain/garden/run";
import { GARDEN_JOB, scheduleGardens } from "@/lib/brain/garden/schedule";
import { runMoment } from "@/lib/brain/moments/dispatch";
import { MOMENT_JOB } from "@/lib/brain/moments/receive";
import { purgeInbox } from "@/lib/brain/moments/status";
import { reconcileSigned, sweepSigned, WITHDRAW_JOB, withdrawSigned } from "@/lib/brain/moments/signed";
import { SUBSCRIBE_JOB, sweepSubscription, tellAdmin } from "@/lib/brain/moments/subscribe";
import { keepPage, PAGE_JOB, sweepPages } from "@/lib/brain/page/keep";
import type { DeliveryHandlers } from "../jobs";

const str = (v: unknown): string => {
  if (typeof v !== "string" || !v) throw new Error("brain job: a field is missing");
  return v;
};

export const jobs: DeliveryHandlers["jobs"] = {
  [MOMENT_JOB]: async (payload, { db, lastAttempt }) => {
    await runMoment(db, str(payload.product), str(payload.eventId), { lastAttempt });
  },
  [SUBSCRIBE_JOB]: async (_payload, { db }) => {
    await tellAdmin(db);
  },
  [WITHDRAW_JOB]: async (payload, { db }) => {
    await withdrawSigned(db, str(payload.organisationId), str(payload.documentId), str(payload.why));
  },
  [GARDEN_JOB]: async (payload, { db }) => {
    await tendSpace(db, str(payload.organisationId), str(payload.spaceId), str(payload.period));
  },
  [PAGE_JOB]: async (payload, { db }) => {
    const cause = payload.cause === "call" || payload.cause === "sent" || payload.cause === "daily" || payload.cause === "stage" ? payload.cause : "asked";
    await keepPage(db, { organisationId: str(payload.organisationId), spaceId: str(payload.spaceId), slot: str(payload.slot), cause });
  },
  [LISTEN_JOB]: async (payload, { db }) => {
    await fileCall(db, str(payload.organisationId), str(payload.meetingId));
  },
  [FORGET_JOB]: async (payload, { db }) => {
    await forgetCall(db, str(payload.organisationId), str(payload.meetingId), str(payload.emittedAt));
  },
  [ARCTIC_CALLS_JOB]: async (payload, { db }) => {
    const told = await tellArcticCalls(db, str(payload.organisationId));
    // Not paired with Arctic: nothing to tell, and nothing to try again. Anything else is tried again.
    if (!told.ok && told.why !== "not_configured") throw new Error(ARCTIC_WORDS[told.why]);
  },
  [LOAD_JOB]: async (payload, { db, lastAttempt }) => {
    const page = payload.page;
    if (typeof page !== "number" || !Number.isInteger(page) || page < 1) throw new Error("brain job: a field is missing");
    await runLoadPage(db, str(payload.organisationId), str(payload.loadId), page, { lastAttempt });
  },
  [FOLLOWUP_JOB]: async (payload, { db }) => {
    const trigger = payload.trigger === "question" ? "question" : "finished";
    await draftFollowup(db, {
      organisationId: str(payload.organisationId),
      roomId: str(payload.roomId),
      inviteeId: str(payload.inviteeId),
      trigger,
      ...(trigger === "question" ? { questionId: str(payload.questionId) } : { visitId: str(payload.visitId) }),
    });
  },
};

export const periodic: DeliveryHandlers["periodic"] = [
  {
    name: "brain-sweep",
    everyMs: 60 * 60_000,
    run: async (db) => {
      const calls = await sweepCalls(db);
      // H14: phone calls filed, read from Cape again a day after their last read, so what Cape took back goes.
      const reread = await sweepCapeCalls(db);
      if (reread) console.log(`[deliver] brain-sweep: ${reread} phone call(s) read from Cape again`);
      const runs = await sweepRuns(db);
      const told = await sweepArcticCalls(db);
      if (calls.forgotten || calls.retried || runs || told) console.log(`[deliver] brain-sweep: ${calls.retried} call(s) asked about again, ${calls.forgotten} forgotten, ${runs} run(s) past their days, Arctic told which calls for ${told} organisation(s)`);
      // Moments (H11): Admin asked again while anything is on (first at start), signed copies whose documents went,
      // signed documents no event brought, old events dropped.
      const asked = await sweepSubscription(db);
      const undone = await sweepSigned(db);
      const caught = await reconcileSigned(db);
      const dropped = await purgeInbox(db);
      if (asked || undone || caught || dropped) console.log(`[deliver] brain-sweep: Admin asked for events: ${asked ? "yes" : "no"}, ${undone} signed cop(ies) to withdraw, ${caught} signed document(s) no event brought, ${dropped} event(s) past their days`);
    },
  },
  {
    name: "brain-briefings",
    everyMs: 5 * 60_000,
    run: async (db) => {
      const done = await sweepBriefings(db);
      if (done.made || done.skipped) console.log(`[deliver] brain-briefings: ${done.made} briefing(s) made, ${done.skipped} not`);
    },
  },
  {
    name: "brain-pages",
    everyMs: 15 * 60_000,
    run: async (db) => {
      const queued = await sweepPages(db);
      if (queued) console.log(`[deliver] brain-pages: ${queued} overview page(s) to keep`);
    },
  },
  {
    name: "brain-garden",
    everyMs: 15 * 60_000,
    run: async (db) => {
      const queued = await scheduleGardens(db);
      if (queued) console.log(`[deliver] brain-garden: ${queued} space(s) to tend`);
    },
  },
];
