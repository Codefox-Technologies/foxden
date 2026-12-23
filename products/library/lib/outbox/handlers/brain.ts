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
  // Retired: nothing queues this any more. One queued before an update is answered here, and does nothing.
  "library.deliver.brain.garden": async () => {},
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
      // Moments: Admin asked again while anything is on (first at start), signed copies whose documents went,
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
];
