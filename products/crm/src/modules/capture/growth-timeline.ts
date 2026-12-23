import { and, desc, eq, inArray, isNull, or, sql as dsql } from "drizzle-orm";
import {
  GROWTH_OUTREACH_KINDS,
  growthFollowUpMore,
  growthFollowUpTask,
  growthJourneyTask,
  growthSurveyMarker,
  growthTaskMarker,
  growthTimelineBatchSchema,
  growthTimelineTitle,
  type GrowthAnsweredEvent,
  type GrowthCampaignEvent,
  type GrowthDownloadedEvent,
  type GrowthOutreachEvent,
  type GrowthScoreEvent,
  type GrowthSignedUpEvent,
  type GrowthTaskEvent,
  type GrowthTimelineEvent,
  type GrowthVisitedEvent,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { closeOfBusinessIn, firstResponseDueAt } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { activities, contacts, deals, tasks, users } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { createTask } from "@/modules/tasks/service";
import { processOutreachEvents } from "./growth-outreach";

/**
 * The batch is already verified and stored. Entries go on the contact only, never a deal, and never as
 * `email_sent`, which counts as a sales touch: a newsletter must not make every lead look freshly
 * contacted. Growth resends what it is not sure arrived, so each kind is written once, under an advisory
 * lock and after a look at what is there: per campaign, contact and kind; per survey answer; per contact
 * and day of visits; per sign-up; per download request; per journey `taskRef` (found by its `Ref
 * <taskRef>.` marker). An event for a contact Fennec does not have is left out. A low survey score makes
 * one open task per contact and survey, and a later one is added to it. A journey's task is due from when
 * the person reached the step, so a late batch is due when it would have been.
 */
type Outcome = { processed: true } | { skipped: string };

export const GROWTH_SOURCE = "growth";

const isSiteEvent = (e: GrowthTimelineEvent): e is GrowthVisitedEvent | GrowthSignedUpEvent => e.kind === "visited" || e.kind === "signed_up";
const isTaskEvent = (e: GrowthTimelineEvent): e is GrowthTaskEvent => e.kind === "task";
const isOutreachEvent = (e: GrowthTimelineEvent): e is GrowthOutreachEvent => (GROWTH_OUTREACH_KINDS as readonly string[]).includes(e.kind);
const isScoreEvent = (e: GrowthTimelineEvent): e is GrowthScoreEvent => e.kind === "score";

/**
 * Four columns on the contact, not a timeline entry. Written only when the event is newer than the one
 * kept, so a late batch never overwrites a newer score and a repeat writes nothing. `score: null` clears
 * all four.
 */
async function processScoreEvents(tx: DbOrTx, events: GrowthScoreEvent[]): Promise<{ known: boolean }> {
  let known = false;
  for (const e of events) {
    const at = new Date(e.at);
    const written = await tx
      .update(contacts)
      .set(e.score === null ? { growthScore: null, growthScoreBand: null, growthScoreAt: at, growthScoreUrl: null } : { growthScore: e.score, growthScoreBand: e.band, growthScoreAt: at, growthScoreUrl: e.url })
      .where(and(eq(contacts.id, e.contactId), dsql`(${contacts.growthScoreAt} IS NULL OR ${contacts.growthScoreAt} < ${at.toISOString()}::timestamptz)`))
      .returning({ id: contacts.id });
    if (written.length) known = true;
    else if (!known) known = (await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, e.contactId)).limit(1)).length > 0;
  }
  return { known };
}

export async function processGrowthTimeline(tx: DbOrTx, payload: Record<string, unknown>): Promise<Outcome> {
  const parsed = growthTimelineBatchSchema.parse(payload);
  const siteWrote = await processSiteEvents(tx, parsed.events.filter(isSiteEvent));
  const downloads = parsed.events.filter((e): e is GrowthDownloadedEvent => e.kind === "downloaded");
  const wroteDownloads = downloads.length ? await writeDownloads(tx, downloads) : { wrote: 0, known: 0 };
  const taskWrote = await processTaskEvents(tx, parsed.events.filter(isTaskEvent));
  const outreachWrote = await processOutreachEvents(tx, parsed.events.filter(isOutreachEvent));
  const scoreWrote = await processScoreEvents(tx, parsed.events.filter(isScoreEvent));
  // Visits, sign-ups, downloads, tasks, outreach and scores are written above; what is left is a campaign's.
  const elsewhere = siteWrote.known || wroteDownloads.wrote > 0 || wroteDownloads.known > 0 || taskWrote.known || outreachWrote.known || scoreWrote.known;
  const events = parsed.events.filter((e): e is GrowthCampaignEvent => !isSiteEvent(e) && e.kind !== "downloaded" && !isTaskEvent(e) && !isOutreachEvent(e) && !isScoreEvent(e));
  if (events.length === 0) return elsewhere ? { processed: true } : { skipped: "no contact in this batch is in Fennec" };
  const batch = { ...parsed, events };
  const campaignIds = [...new Set(batch.events.map((e) => e.campaignId))].sort();
  // In one order, so two batches about the same campaigns never deadlock.
  for (const id of campaignIds) await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext(${`growth-timeline:${id}`}))`);

  const contactIds = [...new Set(batch.events.map((e) => e.contactId))];
  const known = new Set(
    (await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, contactIds))).map((r) => r.id),
  );
  const written = await tx
    .select({ contactId: activities.contactId, payload: activities.payload })
    .from(activities)
    .where(
      and(
        eq(activities.kind, "email_event"),
        inArray(activities.contactId, contactIds),
        dsql`${activities.payload}->>'source' = ${GROWTH_SOURCE}`,
        inArray(dsql`${activities.payload}->>'campaignId'`, campaignIds),
      ),
    );
  const key = (contactId: string | null, campaignId: unknown, kind: unknown) => `${contactId}|${String(campaignId)}|${String(kind)}`;
  const done = new Set(written.map((w) => key(w.contactId, w.payload?.campaignId, w.payload?.event)));
  // An answer is one entry however it comes back, so it is keyed on the answer itself.
  const answerIds = batch.events.flatMap((e) => (e.kind === "answered" ? [e.answer.answerId] : []));
  const answered = new Set(
    answerIds.length
      ? (
          await tx
            .select({ id: dsql<string>`${activities.payload}->'answer'->>'answerId'` })
            .from(activities)
            .where(and(eq(activities.kind, "email_event"), dsql`${activities.payload}->>'source' = ${GROWTH_SOURCE}`, inArray(dsql`${activities.payload}->'answer'->>'answerId'`, answerIds)))
        ).map((r) => r.id)
      : [],
  );

  let wrote = 0;
  for (const event of batch.events) {
    const k = event.kind === "answered" ? `answer|${event.answer.answerId}` : key(event.contactId, event.campaignId, event.kind);
    if (!known.has(event.contactId) || done.has(k) || (event.kind === "answered" && answered.has(event.answer.answerId))) continue;
    done.add(k);
    await recordActivity(tx, {
      kind: "email_event",
      subjectType: "contact",
      subjectId: event.contactId,
      contactId: event.contactId,
      title: growthTimelineTitle(event),
      // The link opens the answer, not the campaign.
      ...(event.kind === "answered" && event.answer.comment.trim() ? { body: event.answer.comment.trim() } : {}),
      occurredAt: new Date(event.at),
      payload: {
        source: GROWTH_SOURCE,
        event: event.kind,
        campaignId: event.campaignId,
        campaignName: event.campaignName,
        url: event.kind === "answered" ? event.answer.url : event.campaignUrl,
        ...(event.kind === "answered" ? { campaignUrl: event.campaignUrl, answer: event.answer } : {}),
      },
    });
    if (event.kind === "answered" && event.answer.raise) await followUpTask(tx, event);
    wrote++;
  }
  if (wrote === 0 && known.size === 0 && !elsewhere) return { skipped: "no contact in this batch is in Fennec" };
  return { processed: true };
}

/** `system` entries, once per contact and day, and once per sign-up. */
async function processSiteEvents(tx: DbOrTx, events: Array<GrowthVisitedEvent | GrowthSignedUpEvent>): Promise<{ known: boolean }> {
  if (!events.length) return { known: false };
  const contactIds = [...new Set(events.map((e) => e.contactId))].sort();
  for (const id of contactIds) await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext(${`growth-timeline-site:${id}`}))`);
  const known = new Set((await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, contactIds))).map((r) => r.id));
  if (!known.size) return { known: false };
  // Only the entries this batch could repeat, never their whole history.
  const days = [...new Set(events.flatMap((e) => (e.kind === "visited" ? [e.day] : [])))];
  const signups = [...new Set(events.flatMap((e) => (e.kind === "signed_up" ? [e.signupId] : [])))];
  const could = [
    ...(days.length ? [and(dsql`${activities.payload}->>'event' = 'visited'`, inArray(dsql`${activities.payload}->>'day'`, days))] : []),
    ...(signups.length ? [and(dsql`${activities.payload}->>'event' = 'signed_up'`, inArray(dsql`${activities.payload}->>'signupId'`, signups))] : []),
  ];
  const written = await tx
    .select({ payload: activities.payload, contactId: activities.contactId })
    .from(activities)
    .where(and(eq(activities.kind, "system"), inArray(activities.contactId, [...known]), dsql`${activities.payload}->>'source' = ${GROWTH_SOURCE}`, or(...could)));
  const keyOf = (e: { contactId: string | null; event: unknown; day?: unknown; signupId?: unknown }) => (e.event === "visited" ? `v|${e.contactId}|${String(e.day)}` : `s|${String(e.signupId)}`);
  const done = new Set(written.map((w) => keyOf({ contactId: w.contactId, event: w.payload?.event, day: w.payload?.day, signupId: w.payload?.signupId })));
  for (const e of events) {
    const k = e.kind === "visited" ? keyOf({ contactId: e.contactId, event: "visited", day: e.day }) : keyOf({ contactId: e.contactId, event: "signed_up", signupId: e.signupId });
    if (!known.has(e.contactId) || done.has(k)) continue;
    done.add(k);
    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: e.contactId,
      contactId: e.contactId,
      title: growthTimelineTitle(e),
      occurredAt: new Date(e.at),
      payload:
        e.kind === "visited"
          ? { source: GROWTH_SOURCE, event: "visited", day: e.day, visits: e.visits, pages: e.pages, sources: e.sources, site: e.site, url: e.url }
          : { source: GROWTH_SOURCE, event: "signed_up", signupId: e.signupId, formName: e.formName, ...(e.pageName ? { pageName: e.pageName } : {}), url: e.url },
    });
  }
  return { known: true };
}

/** One per reference, under a lock on it. An unknown contact is passed over. */
async function processTaskEvents(tx: DbOrTx, events: GrowthTaskEvent[]): Promise<{ known: boolean }> {
  if (!events.length) return { known: false };
  const refs = [...new Set(events.map((e) => e.taskRef))].sort();
  for (const ref of refs) await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext(${`growth-task:${ref}`}))`);
  const contactIds = [...new Set(events.map((e) => e.contactId))];
  const known = new Set((await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, contactIds))).map((r) => r.id));
  if (!known.size) return { known: false };
  const made = new Set(
    (
      await tx
        .select({ body: tasks.body })
        .from(tasks)
        .where(and(inArray(tasks.contactId, [...known]), or(...refs.map((ref) => dsql`position(${growthTaskMarker(ref)} in coalesce(${tasks.body}, '')) > 0`))))
    ).flatMap((t) => refs.filter((ref) => (t.body ?? "").includes(growthTaskMarker(ref)))),
  );
  for (const e of events) {
    if (!known.has(e.contactId) || made.has(e.taskRef)) continue;
    made.add(e.taskRef);
    const words = growthJourneyTask(e);
    const ownerId = (e.assignEmail ? await activePersonByEmail(tx, e.assignEmail) : null) ?? (await dealOwnerOf(tx, e.contactId));
    await createTask(tx, { title: words.title, body: words.body, contactId: e.contactId, ownerId, dueAt: closeOfBusinessIn(e.dueBusinessDays, new Date(e.at)) });
  }
  return { known: true };
}

/** Not an agent, not switched off. */
async function activePersonByEmail(tx: DbOrTx, email: string): Promise<string | null> {
  const [u] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(dsql`lower(${users.email}) = ${email.toLowerCase()}`, isNull(users.disabledAt), eq(users.kind, "person")))
    .limit(1);
  return u?.id ?? null;
}

export const GROWTH_DOWNLOADED = "downloaded";

/** One `system` entry per request, on contacts Fennec still has. */
async function writeDownloads(tx: DbOrTx, downloads: readonly GrowthDownloadedEvent[]): Promise<{ wrote: number; known: number }> {
  const refs = [...new Set(downloads.map((e) => e.requestId))].sort();
  // In one order, so two batches carrying the same requests never deadlock.
  for (const ref of refs) await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext(${`growth-download:${ref}`}))`);
  const contactIds = [...new Set(downloads.map((e) => e.contactId))];
  const known = new Set((await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, contactIds))).map((r) => r.id));
  const written = new Set(
    (
      await tx
        .select({ ref: dsql<string>`${activities.payload}->>'ref'` })
        .from(activities)
        .where(
          and(
            eq(activities.kind, "system"),
            dsql`${activities.payload}->>'source' = ${GROWTH_SOURCE}`,
            dsql`${activities.payload}->>'kind' = ${GROWTH_DOWNLOADED}`,
            inArray(dsql`${activities.payload}->>'ref'`, refs),
          ),
        )
    ).map((r) => r.ref),
  );
  let wrote = 0;
  for (const event of downloads) {
    if (!known.has(event.contactId) || written.has(event.requestId)) continue;
    written.add(event.requestId);
    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: event.contactId,
      contactId: event.contactId,
      title: growthTimelineTitle(event),
      occurredAt: new Date(event.at),
      payload: { source: GROWTH_SOURCE, kind: GROWTH_DOWNLOADED, ref: event.requestId, guideId: event.guideId, guideName: event.guideName, url: event.guideUrl },
    });
    wrote++;
  }
  return { wrote, known: known.size };
}

/** Of the contact's most recently changed open deal, while the owner is an active person. */
async function dealOwnerOf(tx: DbOrTx, contactId: string): Promise<string | null> {
  const [deal] = await tx
    .select({ ownerId: deals.ownerId })
    .from(deals)
    .where(and(eq(deals.contactId, contactId), eq(deals.status, "open")))
    .orderBy(desc(deals.updatedAt))
    .limit(1);
  if (!deal?.ownerId) return null;
  const [u] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, deal.ownerId), isNull(users.disabledAt), eq(users.kind, "person"))).limit(1);
  return u?.id ?? null;
}

/** Added to the contact's open task on that survey, else a new task. Call once per answer. */
async function followUpTask(tx: DbOrTx, event: GrowthAnsweredEvent): Promise<void> {
  const surveyId = event.answer.surveyId;
  if (surveyId) {
    const [open] = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.contactId, event.contactId), isNull(tasks.completedAt), isNull(tasks.dismissedAt), dsql`position(${growthSurveyMarker(surveyId)} in coalesce(${tasks.body}, '')) > 0`))
      .orderBy(desc(tasks.createdAt))
      .limit(1);
    if (open) {
      await tx.update(tasks).set({ body: dsql`coalesce(${tasks.body}, '') || ${growthFollowUpMore(event)}` }).where(eq(tasks.id, open.id));
      return;
    }
  }
  const words = growthFollowUpTask(event);
  await createTask(tx, { title: words.title, body: words.body, contactId: event.contactId, ownerId: await dealOwnerOf(tx, event.contactId), dueAt: firstResponseDueAt(new Date()) });
}
