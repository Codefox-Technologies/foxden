import { and, eq, inArray, notInArray, sql as dsql } from "drizzle-orm";
import { closeOfBusinessIn } from "@/common/business-days";
import { newId } from "@/common/ids";
import { normalizeEmail, normalizePhone } from "@/common/normalize";
import { arcticDisplayUrl } from "@/lib/arctic-display";
import type { DbOrTx } from "@/db/client";
import { arcticBookingLead, arcticWithdrawnMeetingId, isArcticBooking, isArcticWithdrawal, normalizeArcticMeeting } from "./arctic-webhook";
import { parseCorsacDocument, processCorsacDocument } from "./corsac-document";
import { processCorsacActivity } from "./corsac-activity";
import {
  activities as activitiesTable,
  calls as callsTable,
  contacts,
  partners,
  users,
  webhookDeliveries,
} from "@/db/schema";
import { features } from "@/config/env";
import { recordActivity } from "@/modules/activities/service";
import { matchCallNumber } from "@/modules/calls/attribution";
import { enqueueCallSignalExtraction } from "@/modules/calls/signals";
import {
  classifyCallFromTranscript,
  isConnectedOutcome,
  mapDisposition,
  reclassifyConnectedVoicemail,
  type CallOutcome,
} from "@/modules/leads/call-outcomes";
import { findByNormalizedIdentity } from "@/modules/contacts/repository";
import { openDealForContact } from "@/modules/deals/contacts";
import { enqueueJob } from "@/modules/jobs/service";
import { createInboundLead, openWorkingLead } from "@/modules/leads/service";
import { ARCTIC_SOURCE } from "@/modules/leads/calendar-status";
import { activeUserByEmail, beginMeetingMoves, moveLeadForMeeting } from "@/modules/leads/meeting-moves";
import { moveLeadForCall } from "@/modules/leads/outreach";
import { defaultPipeline } from "@/modules/pipelines/service";
import { intakeLeadSource } from "@/modules/settings/registry";
import { createTask } from "@/modules/tasks/service";
import { callOutcomeRoles, callOutcomeWords, isOfferedOption } from "@/modules/settings/option-lists";
import { notifyNewLead } from "@/modules/notifications/service";
import { partnerOverQuota } from "@/modules/portal/intake-quota";
import { referralAlertFor, referralPushPayload } from "@/modules/portal/referral-alert";
import {
  cloudtalkCallSchema,
  normalizeCloudtalkPayload,
  websiteExtras,
  websiteLeadSchema,
  type CloudtalkCall,
  type RecallMeeting,
  type WebsiteLead,
} from "./validation";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { activeCustomFields, setCustomValues } from "@/modules/custom-fields/service";
import { CustomFieldError, parseCustomValue, type CustomField } from "@/modules/custom-fields/values";

/**
 * Where a stored delivery came from. `corsac` is the suite rail
 * (`document.completed`); `corsac_activity` is Corsac's public webhook system,
 * a separate trust relationship with its own secret and key namespace (play 15).
 * `library` is a Library room linked to a deal: its visits, questions and
 * published versions (modules/capture/library-room.ts).
 */
export type WebhookSource = "website" | "recall" | "cloudtalk" | "corsac" | "corsac_activity" | "cape" | "library";

/**
 * Persist an inbound webhook delivery and enqueue its processing job
 * in one transaction. Replays (same source + idempotency key) are
 * silent no-ops. Returns the delivery id, or null on replay.
 */
export async function recordWebhookDelivery(
  tx: DbOrTx,
  source: WebhookSource,
  idempotencyKey: string,
  payload: Record<string, unknown>,
): Promise<string | null> {
  const id = newId("whd");
  const inserted = await tx
    .insert(webhookDeliveries)
    .values({ id, source, idempotencyKey, payload })
    .onConflictDoNothing()
    .returning({ id: webhookDeliveries.id });
  if (inserted.length === 0) return null;

  await enqueueJob(tx, "webhook.process", { deliveryId: id }, { idempotencyKey: `webhook-process:${id}` });
  return id;
}

/** Worker entry: route a stored delivery to its processor. */
export async function processDelivery(tx: DbOrTx, deliveryId: string): Promise<void> {
  const delivery = (await tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, deliveryId)).limit(1))[0];
  // `skipped` is as final as `processed`: a delivery the processor deliberately
  // passed over (a colleague's view, an address nobody knew then) must not be
  // re-decided days later by a re-drive — for a document view that would put a
  // stale line on a deal and ring its owner about a moment long gone.
  if (!delivery || delivery.status === "processed" || delivery.status === "skipped") return;

  try {
    let skipped: string | null = null;
    if (delivery.source === "website") {
      const lead = websiteLeadSchema.parse(delivery.payload);
      await processWebsiteLead(tx, lead, { extras: websiteExtras(delivery.payload) });
    } else if (delivery.source === "recall" && isArcticBooking(delivery.payload)) {
      // The same door as a meeting, a different thing: a guest who booked a time, filed as an inbound
      // lead. No callback task: they already have a meeting in the diary.
      const { lead, sourceDetail } = arcticBookingLead(delivery.payload);
      await processWebsiteLead(tx, lead, { sourceDetail, createSlaTask: false });
    } else if (delivery.source === "recall" && isArcticWithdrawal(delivery.payload)) {
      await withdrawArcticMeeting(tx, arcticWithdrawnMeetingId(delivery.payload));
    } else if (delivery.source === "recall") {
      const meeting = normalizeArcticMeeting(delivery.payload);
      await processRecallMeeting(tx, meeting);
    } else if (delivery.source === "corsac") {
      const outcome = await processCorsacDocument(tx, parseCorsacDocument(delivery.payload));
      if (outcome.skipped) skipped = outcome.skipped;
    } else if (delivery.source === "cape") {
      // Lazy: cape-call.ts reuses processCloudtalkCall from this module.
      const { processCapeEvent } = await import("./cape-call");
      const outcome = await processCapeEvent(tx, delivery.payload);
      if (outcome.skipped) skipped = outcome.skipped;
    } else if (delivery.source === "corsac_activity") {
      const outcome = await processCorsacActivity(tx, delivery.payload as Record<string, unknown>);
      if ("skipped" in outcome) skipped = outcome.skipped;
    } else if (delivery.source === "library") {
      const { processLibraryEvent } = await import("./library-room");
      const outcome = await processLibraryEvent(tx, delivery.payload);
      if ("skipped" in outcome) skipped = outcome.skipped;
    } else if (delivery.source === "cloudtalk") {
      const call = cloudtalkCallSchema.parse(normalizeCloudtalkPayload(delivery.payload as Record<string, unknown>));
      await processCloudtalkCall(tx, call);
    } else {
      throw new Error(`Unknown webhook source: ${delivery.source}`);
    }
    // A delivery the processor deliberately passed over is `skipped`, with its
    // reason where an operator looking at the delivery log will find it — "why
    // didn't this land anywhere?" should never need a debugger.
    await tx
      .update(webhookDeliveries)
      .set({ status: skipped ? "skipped" : "processed", processedAt: new Date(), error: skipped })
      .where(eq(webhookDeliveries.id, deliveryId));
  } catch (err) {
    // Record the failure on a SEPARATE connection (base `db`, not `tx`). This
    // handler runs inside the outbox job's transaction and we re-throw so the
    // outbox can retry / dead-letter the job — which rolls THIS transaction back.
    // Writing the status through `tx` would vanish with that rollback, leaving the
    // delivery stuck on `pending` (a silent, invisible failure — exactly what hid
    // the CloudTalk `direction: null` dead-letters). The base `db` commits
    // independently, so a stalled delivery is actually visible as `failed`. The
    // failure path never touched this row inside `tx`, so there's no lock conflict.
    // Lazy import so merely importing this module's pure functions never forces
    // the DB client (and its env) to instantiate — only this runtime path does.
    const { db } = await import("@/db/client");
    await db
      .update(webhookDeliveries)
      .set({
        status: "failed",
        error: err instanceof Error ? err.message.slice(0, 2000) : String(err),
      })
      // Guard against downgrading a delivery a CONCURRENT worker already committed
      // as `processed`: with multiple workers, a stalled attempt whose lease was
      // reaped can throw here after another attempt has succeeded — this must not
      // overwrite that success back to `failed`. The `<> 'processed'` predicate
      // makes the write a no-op in that race while still surfacing genuine failures.
      .where(
        and(
          eq(webhookDeliveries.id, deliveryId),
          notInArray(webhookDeliveries.status, ["processed", "skipped"]),
        ),
      );
    throw err;
  }
}

export function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/);
  return { firstName: parts[0] ?? full, lastName: parts.slice(1).join(" ") };
}

/**
 * Website submission → an inbound **lead** (not a deal). Delegates to
 * createInboundLead: contact merge, a lead in the `new` bucket, a first-response
 * SLA task, and a team push. A human then Qualifies the lead into a deal. The
 * brand comes from the default pipeline so lead analytics stay branded.
 * `createSlaTask: false` is used by the one-time JSONL backlog import.
 */
export async function processWebsiteLead(
  tx: DbOrTx,
  lead: WebsiteLead,
  opts: {
    sourceDetail?: string;
    createSlaTask?: boolean;
    source?: "website" | "referral";
    /** The keys beyond the schema's (`websiteExtras`): stored in the lead's custom fields of the same key. */
    extras?: Record<string, unknown>;
  } = {},
): Promise<{ contactId: string; leadId: string; createdLead: boolean }> {
  // The sender's own two fields win when it has them; `splitName` is the
  // fallback for the eight-key website shape, which only ever carries one.
  const split = splitName(lead.name);
  const firstName = lead.firstName?.trim() || split.firstName;
  const lastName = lead.lastName?.trim() || split.lastName;

  const pipeline = await defaultPipeline(tx);
  if (!pipeline) throw new Error("This instance has no pipeline; run npm run db:bootstrap on its server to set one up.");

  // Past the cap (S-8). Counted HERE rather than at the door, and the difference
  // is the whole control: no lead exists until this job runs, so fifty
  // submissions posted in one second would all be counted against a total of
  // zero and all let through. Inside this transaction the count is exact and the
  // writes serialize behind it.
  //
  // The delivery row stays — it is the record of what was attempted, and the
  // thing an operator looks at when a partner asks why nothing arrived — and
  // nothing reaches the funnel. Thrown rather than returned so the job is not
  // quietly marked processed.
  if (lead.partnerId && (await partnerOverQuota(tx, lead.partnerId))) {
    throw new Error("partner_over_quota");
  }

  // A partner referring someone whose address they don't have leaves their own
  // in the form (the respondent's). Matched on it, the referral was filed on the
  // partner's own record, refused its credit, and the person's details were
  // later typed over the partner's (Bastian). Their own email or mobile
  // never identifies the person they refer.
  let email: string | null | undefined = lead.email;
  let phone = lead.phone ?? undefined;
  if (lead.partnerId) {
    const own = (
      await tx
        .select({ email: contacts.normalizedEmail, phone: contacts.normalizedPhone })
        .from(partners)
        .innerJoin(contacts, eq(contacts.id, partners.contactId))
        .where(eq(partners.id, lead.partnerId))
        .limit(1)
    )[0];
    if (own?.email && normalizeEmail(email) === own.email) email = undefined;
    if (own?.phone && normalizePhone(phone) === own.phone) phone = undefined;
  }

  const result = await createInboundLead(tx, {
    firstName,
    lastName,
    email,
    phone,
    hqPhone: lead.hqPhone ?? undefined,
    jobTitle: lead.jobTitle ?? undefined,
    linkedinUrl: lead.linkedinUrl ?? undefined,
    companyName: lead.company ?? undefined,
    // Every one of these has had a column since the go-live spec and none of
    // them was being written: `vertical`, `companySize` and `location` were
    // never passed, and `website` and `language` were accepted on the wire and
    // then dropped on the floor here.
    vertical: lead.vertical ?? undefined,
    companySize: lead.companySize ?? undefined,
    location: lead.location ?? undefined,
    // The sender's words. Once the workspace has saved its lead sources, they
    // are kept only when they are one of them: an enquiry is never refused over
    // a label.
    leadSource: (await intakeLeadSource(tx, lead.leadSource)) ?? undefined,
    companyWebsite: lead.website ?? undefined,
    brandId: pipeline.brandId,
    // A submission that carried a verifiable partner token is a REFERRAL, and
    // the source column is forced here rather than offered on the form. A picker
    // would be a way to mislabel where business came from, and play 25 depends
    // on that column meaning something.
    source: lead.partnerId || lead.partnerTokenRefusal ? "referral" : opts.source ?? "website",
    sourceDetail:
      opts.sourceDetail ?? (lead.partnerId || lead.partnerTokenRefusal ? "partner-referral" : "contact-form"),
    partnerId: lead.partnerId ?? null,
    actorPartnerUserId: lead.partnerUserId ?? null,
    partnerTokenRefusal: lead.partnerTokenRefusal ?? null,
    message: lead.message || null,
    preferredLanguage: (await isOfferedOption(tx, "language", lead.language)) ? lead.language : "en",
    receivedAt: lead.submittedAt ? new Date(lead.submittedAt) : undefined,
    createSlaTask: opts.createSlaTask,
    // Pampas' own id for the response, so its link to the lead can be resolved (modules/source-records).
    sourcePayload: lead.pampasResponseId ? { pampasResponseId: lead.pampasResponseId } : undefined,
  });

  // A partner referral is told about differently from a website enquiry, and
  // only when it actually created a lead: a folded submission sends the quieter
  // repeat-inbound notification `createInboundLead` already fires, because a
  // referral that did NOT create a lead must not read like one that did.
  //
  // A job rather than an inline send: the mail is a side effect of a webhook,
  // the provider can be down, and a referral is worth a retry ladder. It also
  // keeps a Resend round-trip out of the delivery's transaction.
  // A key that names a lead custom field lands in it (PART-10), its value held to
  // the field's type; a lead that was already here keeps the values it has.
  const { values } = await leadExtras(tx, opts.extras ?? {});
  if (Object.keys(values).length > 0) {
    await setCustomValues(tx, { entity: "lead", recordId: result.leadId, values, actorUserId: null, onlyBlank: !result.createdLead });
  }

  if (result.createdLead && lead.partnerId) {
    await enqueueJob(
      tx,
      "lead.referral_alert",
      { leadId: result.leadId, partnerId: lead.partnerId },
      { idempotencyKey: `referral-alert:${result.leadId}` },
    );
    // The pop-up is not the job's. It is only rows in the outbox, so it rides
    // this transaction and goes out once, with the lead: sent by the job, it
    // went out again on every retry of the mail — five buzzes on every phone
    // across one Resend outage. The tag makes a repeat replace the one already
    // showing rather than stack under it.
    const referral = await referralAlertFor(tx, result.leadId);
    if (referral) {
      await notifyNewLead(
        tx,
        "referral",
        { ...referralPushPayload(referral.alert), url: `/leads/${result.leadId}`, tag: `referral:${result.leadId}` },
        // A website referral arrives with nobody owning it yet: a rule that tells the owner tells the admins.
        { event: "referral", ownerId: null },
      );
    }
  }
  return result;
}

/**
 * A sender's extra keys (PART-10): the values that fit the lead custom field
 * of the same key, and the keys dropped, a field nobody made or a value that
 * does not fit it. The door answers with `ignored` so a sender sees what was
 * not kept; the worker stores `values`. A lead is never refused over them.
 */
export async function leadExtras(db: DbOrTx, extras: Record<string, unknown>): Promise<{ values: Record<string, unknown>; ignored: string[] }> {
  const values: Record<string, unknown> = {};
  const ignored: string[] = [];
  if (Object.keys(extras).length === 0) return { values, ignored };
  const fields = new Map((await activeCustomFields(db, "lead")).map((f) => [f.key, f]));
  for (const [key, value] of Object.entries(extras)) {
    const field = fields.get(key);
    // ponytail: a relation field (a linked record) is not taken from a sender; add it when one needs to link.
    if (field && field.type !== "relation" && fitsField(field, value)) values[key] = value;
    else ignored.push(key);
  }
  return { values, ignored };
}

function fitsField(field: CustomField, value: unknown): boolean {
  try {
    parseCustomValue(field, value);
    return true;
  } catch (err) {
    if (err instanceof CustomFieldError) return false;
    throw err;
  }
}

/** Render an Arctic summary as the activity body (markdown-ish plain text). */
export function renderRecallBody(meeting: RecallMeeting): string {
  const parts: string[] = [];
  if (meeting.summary?.tldr) parts.push(meeting.summary.tldr.trim());
  if (meeting.summary?.decisions?.length) {
    parts.push("Decisions:\n" + meeting.summary.decisions.map((d) => `• ${d}`).join("\n"));
  }
  if (meeting.summary?.topics?.length) {
    parts.push(`Topics: ${meeting.summary.topics.join(", ")}`);
  }
  if (meeting.recallUrl) {
    parts.push(`Full notes & transcript: ${arcticDisplayUrl(meeting.recallUrl)}`);
  }
  return parts.join("\n\n");
}

/**
 * Delete an Arctic meeting from the timeline: remove the mirrored `meeting`
 * activities (one per matched contact, linked by `payload.recallMeetingId`). The
 * raw webhook ingest row in `webhook_deliveries` is deliberately left untouched —
 * it is the immutable audit record of what Arctic sent, and Reports → Meetings
 * reads it as a read-only log. Any logged-in user may delete any meeting (shared
 * team record). Returns how many timeline entries were removed.
 */
export async function deleteMeeting(tx: DbOrTx, meetingId: string): Promise<{ activities: number }> {
  const acts = await tx
    .delete(activitiesTable)
    .where(dsql`${activitiesTable.payload}->>'recallMeetingId' = ${meetingId}`)
    .returning({ id: activitiesTable.id });
  return { activities: acts.length };
}

/**
 * Arctic withdrew a meeting (deleted, or no longer shared with members): its activities leave every timeline, and
 * the stored delivery that carried it goes too, with the transcript it held. Without that delivery the meeting's key
 * is free, so sharing it again later arrives as a new meeting instead of a replay.
 */
export async function withdrawArcticMeeting(tx: DbOrTx, meetingId: string): Promise<void> {
  await deleteMeeting(tx, meetingId);
  await tx
    .delete(webhookDeliveries)
    .where(and(eq(webhookDeliveries.source, "recall"), eq(webhookDeliveries.idempotencyKey, `recall:${meetingId}`)));
}

/**
 * Arctic meeting-completed event → `meeting` activities on the timelines
 * of every matched contact (external attendees matched by normalized
 * email), plus one follow-up task per action item on the primary deal.
 *
 * Match-only by design: unknown attendees never create contacts — a
 * meeting participant is not a lead until someone decides they are.
 */
export async function processRecallMeeting(
  tx: DbOrTx,
  meeting: RecallMeeting,
): Promise<{ matchedContacts: number; taskIds: string[] }> {
  const externalEmails = [
    ...new Set(
      meeting.attendees
        .filter((a) => a.external)
        .map((a) => normalizeEmail(a.email))
        .filter((e): e is string => Boolean(e)),
    ),
  ];
  if (externalEmails.length === 0) return { matchedContacts: 0, taskIds: [] };

  const matched = await tx.select().from(contacts).where(inArray(contacts.normalizedEmail, externalEmails));
  if (matched.length === 0) return { matchedContacts: 0, taskIds: [] };

  const participants = meeting.attendees.map((a) => a.name || a.email);
  const occurredAt = new Date(meeting.startedAt);
  const body = renderRecallBody(meeting);
  const taskIds: string[] = [];

  // Arctic notifies twice per meeting (on completion, then again once the
  // AI summary lands). The second delivery updates the existing activity
  // in place; action-item tasks are created exactly once, tracked via the
  // `actionItemsTasked` flag on the activity payload.
  const existing = await tx
    .select()
    .from(activitiesTable)
    .where(dsql`${activitiesTable.payload}->>'recallMeetingId' = ${meeting.meetingId}`);
  const priorTasked = existing.some((a) => (a.payload as Record<string, unknown> | null)?.actionItemsTasked === true);
  let primaryDealTasked = priorTasked;

  // Play 19, second rung: Arctic having recorded the meeting is the strongest
  // evidence in the product that a discovery was actually held, and it arrives
  // on an event rather than a window — so there is no backlog to replay and no
  // tick to fail. The move rides the branch that INSERTS the activity, which is
  // what makes the second delivery (the one carrying the AI summary) a no-op:
  // one meeting, one status change, one timeline line.
  const run = await beginMeetingMoves(tx);
  // The organiser called the meeting, so naming them is honest. An address that
  // belongs to nobody here leaves the move unattributed rather than inventing a
  // rep who had nothing to do with it.
  const organiser = run.gate.enabled ? await activeUserByEmail(tx, meeting.organizerEmail) : null;

  for (const contact of matched) {
    const openDeal = await openDealForContact(tx, contact.id);

    const willTask = !primaryDealTasked && Boolean(openDeal) && Boolean(meeting.summary?.actionItems?.length);
    const payload = {
      source: "recall",
      recallMeetingId: meeting.meetingId,
      recallUrl: meeting.recallUrl ?? null,
      platform: meeting.platform ?? null,
      actionItemsTasked: priorTasked || willTask,
    };
    const prior = existing.find((a) => a.contactId === contact.id);
    if (prior) {
      await tx
        .update(activitiesTable)
        .set({
          body: body || null,
          outcomeSummary: meeting.summary?.tldr?.slice(0, 500) || null,
          transcript: meeting.transcript ?? null,
          durationMinutes: Math.max(1, Math.round(meeting.durationSec / 60)),
          participants,
          payload,
        })
        .where(eq(activitiesTable.id, prior.id));
    } else {
      await recordActivity(tx, {
        kind: "meeting",
        subjectType: openDeal ? "deal" : "contact",
        subjectId: openDeal ? openDeal.id : contact.id,
        contactId: contact.id,
        dealId: openDeal?.id ?? null,
        title: `Meeting — ${meeting.title}`,
        body: body || null,
        participants,
        durationMinutes: Math.max(1, Math.round(meeting.durationSec / 60)),
        outcomeSummary: meeting.summary?.tldr?.slice(0, 500) || null,
        transcript: meeting.transcript ?? null,
        occurredAt,
        payload,
      });
      // Asked even while the moves are off or capped: it says why it did not
      // move, and the recording still proves the discovery sat.
      await moveLeadForMeeting(tx, run, {
        contactId: contact.id,
        person: `${contact.firstName} ${contact.lastName}`.trim() || contact.email || "them",
        at: occurredAt,
        title: meeting.title,
        to: STAGE_KEY.meeting_held,
        actorUserId: organiser?.id ?? null,
        source: ARCTIC_SOURCE,
        recorded: true,
        recordingId: meeting.meetingId,
        payload: { recallMeetingId: meeting.meetingId },
      });
    }

    // Action items become tasks once, on the first matched contact's deal.
    if (willTask && openDeal) {
      primaryDealTasked = true;
      // Close of business, like every task the system raises: a 21:00 call's
      // action items fell due at 21:00 and rang after hours.
      const dueAt = closeOfBusinessIn(2, occurredAt);
      for (const item of meeting.summary?.actionItems ?? []) {
        taskIds.push(
          await createTask(tx, {
            title: item.text.slice(0, 300),
            body: [
              `Action item from meeting "${meeting.title}"`,
              item.owner ? `Owner in meeting: ${item.owner}` : null,
              meeting.recallUrl ? `Notes: ${arcticDisplayUrl(meeting.recallUrl)}` : null,
            ]
              .filter(Boolean)
              .join("\n"),
            contactId: contact.id,
            dealId: openDeal.id,
            ownerId: openDeal.ownerId ?? null,
            dueAt,
          }),
        );
      }
    }
  }

  return { matchedContacts: matched.length, taskIds };
}

/**
 * "Create lead from meeting" (Reports → Meetings). Turn an Arctic meeting's
 * external attendees into leads — one per attendee not already in the CRM — then
 * re-run {@link processRecallMeeting} so the meeting lands on the new contact(s)'
 * timeline. This is the human deciding an unmatched meeting participant IS a lead
 * (the match-only rule stays; it just matches now). Idempotent: attendees who are
 * already contacts are skipped, and the meeting-activity upsert dedupes on
 * `recallMeetingId`, so a double-click creates nothing extra.
 */
export async function createLeadsFromRecallMeeting(
  tx: DbOrTx,
  meetingId: string,
  opts: { actorUserId?: string | null } = {},
): Promise<{ createdLeadIds: string[]; matchedContacts: number }> {
  const delivery = (
    await tx
      .select({ payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.source, "recall"), eq(webhookDeliveries.idempotencyKey, `recall:${meetingId}`)))
      .limit(1)
  )[0];
  if (!delivery) throw new Error(`No Arctic meeting delivery for ${meetingId}`);
  const meeting = normalizeArcticMeeting(delivery.payload);

  const pipeline = await defaultPipeline(tx);
  if (!pipeline) throw new Error("This instance has no pipeline; run npm run db:bootstrap on its server to set one up.");

  const createdLeadIds: string[] = [];
  const seen = new Set<string>();
  for (const a of meeting.attendees) {
    if (!a.external) continue;
    const email = normalizeEmail(a.email);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    // Skip anyone already in the CRM (idempotent re-click / partial prior match).
    if (await findByNormalizedIdentity(tx, email, null)) continue;
    const { firstName, lastName } = splitName(a.name || a.email);
    const res = await createInboundLead(tx, {
      firstName,
      lastName,
      email: a.email,
      brandId: pipeline.brandId,
      source: "referral",
      sourceDetail: `Arctic meeting: ${meeting.title}`.slice(0, 200),
      preferredLanguage: "en",
      createSlaTask: false, // a met contact isn't a fresh inbound needing an SLA callback
      actorUserId: opts.actorUserId ?? null,
    });
    if (res.createdLead) createdLeadIds.push(res.leadId);
  }

  // Attendees are contacts now → re-run the processor so the meeting (and any
  // action items, once it has a deal) lands on their timeline.
  const { matchedContacts } = await processRecallMeeting(tx, meeting);
  return { createdLeadIds, matchedContacts };
}

/** Resolve a CloudTalk agent email to a CRM user id (case-insensitive). */
async function findUserIdByEmail(tx: DbOrTx, email: string | null | undefined): Promise<string | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(dsql`lower(${users.email}) = ${normalized}`)
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * Who owns this person's live enquiry, if anybody — the rep a call-back task
 * should land on when the caller is already known but has no deal yet. A lead
 * in Nurture is live too: `openWorkingLead` is the one rule for which lead that is.
 */
async function openLeadOwner(tx: DbOrTx, contactId: string): Promise<string | null> {
  return (await openWorkingLead(tx, contactId))?.ownerId ?? null;
}

/** Human timeline title for a call, e.g. "Outbound call · 4m 30s". */
function renderCallTitle(direction: "inbound" | "outbound", connected: boolean, talkTimeSec: number): string {
  const dir = direction === "inbound" ? "Inbound call" : "Outbound call";
  if (!connected) return `${dir} · no answer`;
  const mins = Math.floor(talkTimeSec / 60);
  const secs = talkTimeSec % 60;
  return `${dir} · ${mins > 0 ? `${mins}m ${secs}s` : `${secs}s`}`;
}

/**
 * CloudTalk call-completed event → a `calls` row (the metrics backbone) plus,
 * when the counterparty number matches a known contact, a mirrored `call`
 * activity on their timeline. Match-only by design: an unknown number never
 * creates a contact — the call is still logged, attributed to the rep, for
 * manual linking later. A call to a known person moves their lead forward
 * (Outreach attempted, or Contacted once a connection is final:
 * `moveLeadForCall`); it never moves a deal stage.
 *
 * Idempotent on the CloudTalk call id via `calls_provider_call_uq`: a
 * redelivery inserts nothing and records no second activity.
 */
/**
 * What a second provider settles itself when it reuses the CloudTalk ingest (Cape, stage 9). Every field is optional
 * and absent means CloudTalk's behaviour, unchanged.
 */
interface CallIngestOptions {
  /** The `calls.provider` the row is filed under (with the call id, the idempotency key). Default `cloudtalk`. */
  provider?: "cloudtalk" | "cape";
  /** A contact the sender named exactly (click-to-call): used when it exists, else the phone match. */
  contactId?: string | null;
  /** The outcome the sender already settled — skips the CloudTalk disposition / transcript / talk-time ladder. */
  outcome?: CallOutcome;
  /** The sender's real end time, instead of start + talk seconds. */
  endedAt?: Date | null;
  /** The raw body to keep losslessly, when it is not `call` itself. */
  payload?: Record<string, unknown>;
}

export async function processCloudtalkCall(
  tx: DbOrTx,
  call: CloudtalkCall,
  opts: CallIngestOptions = {},
): Promise<{ callId: string; contactId: string | null; duplicate: boolean }> {
  const provider = opts.provider ?? "cloudtalk";
  // One delivery per call: CloudTalk's "call ended" Automation fires once, and we
  // transcribe its recording ourselves — so there is no "call ended" vs
  // "transcript" pairing to choreograph. (The comment this replaces still named
  // the old "Transcription created" trigger, dropped in b570a6d8, and reading it
  // is how you conclude a missed call can never reach Fennec: there is nothing to
  // transcribe, so nothing would be sent. A call that ends unanswered is still a
  // call that ended.)
  //
  // Direction is a SOFT field: CloudTalk's Automation sometimes posts it as null
  // (its template variable failed to resolve) — which used to throw here and
  // dead-letter a real, recorded call, leaving it invisibly stuck. Never do that
  // over a soft field: default a missing/null direction rather than rejecting.
  //
  // What the default IS now depends on what the sender said the event was. The
  // old default — outbound, because this is an outbound sales-dialer account —
  // was correct for the only event that existed and is exactly wrong for this
  // one: a missed call or a voicemail is, by definition, somebody ringing US.
  // An explicit `direction` still wins in both cases, so an outbound call that
  // reached a voicemail box stays outbound.
  const direction: "inbound" | "outbound" =
    call.direction ?? (call.event === "missed" || call.event === "voicemail" ? "inbound" : "outbound");

  const ownerId = await findUserIdByEmail(tx, call.agentEmail);
  // CloudTalk's call-ended event carries a real start time; a body that omits it
  // falls back to receipt time (the webhook lands minutes after the call, same
  // day — fine for the date-bucketed Manager report).
  const startedAt = call.startedAt ? new Date(call.startedAt) : new Date();
  // Whoever owns the number: their mobile, direct line, HQ line or their
  // company's number, the most plausible person on a shared line (`matchCallNumber`).
  // A contact the sender named exactly (Cape's click-to-call) wins when it
  // exists; otherwise the number decides.
  const named = opts.contactId
    ? ((await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, opts.contactId)).limit(1))[0] ?? null)
    : null;
  const match = named ? null : await matchCallNumber(tx, { number: call.externalNumber, ownerId, at: startedAt });
  const contact = named ?? (match ? { id: match.contactId } : null);

  // A missed call and a voicemail settle their own outcome: nobody spoke, so
  // there is no rep disposition worth trusting and no conversation to read.
  // Asserting it from the event — rather than letting `talkTimeSec: 0` fall
  // through to the same answer — is what makes the row provable. The two differ
  // only in whether the caller left audio behind, and the enum has no separate
  // member for that (a voicemail is not a connection), so both are no_answer.
  //
  // Otherwise the existing ladder stands: CloudTalk's rep disposition when it
  // maps to one of ours, else the transcript decides — a voicemail greeting or an
  // empty ("not responded") transcript is no_answer, a real conversation is
  // call_connected — else talk time, because when we transcribe the audio
  // ourselves the transcript isn't ready at ingest. Talk time only says somebody
  // picked up (`connected`, which the missed-call rescue reads); whether that
  // was a conversation that moves a lead to Contacted is `isConnectedCall`'s
  // talk-time rule (`connected_call_seconds`), which judges every
  // `call_connected` written here by its talk time, whatever decided it.
  const missedEvent = call.event === "missed" || call.event === "voicemail";
  const [roles, words] = await Promise.all([callOutcomeRoles(tx), callOutcomeWords(tx)]);
  const outcome: string = opts.outcome
    ? opts.outcome
    : missedEvent
    ? ("no_answer" as const)
    : ((typeof call.outcome === "string" ? mapDisposition(call.outcome, words) : null) ??
      (call.transcript
        ? classifyCallFromTranscript(call.transcript, words)
        : call.talkTimeSec > 0
          ? "call_connected"
          : "no_answer"));
  // `connected` follows the outcome so the report's connected metric is accurate:
  // a voicemail isn't a real connection → not connected.
  const connected = isConnectedOutcome(outcome, roles);

  // The contact's open deal, so the call attaches to the active pipeline.
  const openDeal = contact ? await openDealForContact(tx, contact.id) : undefined;

  const callRowId = newId("call");
  const inserted = await tx
    .insert(callsTable)
    .values({
      id: callRowId,
      provider,
      providerCallId: call.callId,
      direction,
      campaign: call.campaign ?? null,
      externalNumber: call.externalNumber ?? null,
      contactId: contact?.id ?? null,
      dealId: openDeal?.id ?? null,
      ownerId,
      // Every call gets an outcome (Bastian): CloudTalk disposition if it maps to
      // one of ours, else derived from whether the call was answered.
      outcome,
      connected,
      startedAt,
      // CloudTalk's API doesn't return a call end time (their webhook maps
      // `endedAt` to the talk-time value), so derive it: start + talk seconds.
      // Null when nothing connected (no talk time to add).
      endedAt:
        opts.endedAt !== undefined
          ? opts.endedAt
          : call.talkTimeSec > 0
            ? new Date(startedAt.getTime() + call.talkTimeSec * 1000)
            : null,
      talkTimeSec: call.talkTimeSec,
      aiSummary: call.aiSummary ?? null,
      aiNotes: call.aiNotes ?? null,
      // A voicemail IS the recording of this call, and the only place the caller
      // is likely to say their name and what they want. Storing it here is what
      // puts it on the existing transcription path — no second pipeline, and the
      // transcript lands on this same row.
      recordingUrl: call.recordingUrl ?? call.voicemailUrl ?? null,
      transcriptUrl: call.transcriptUrl ?? null,
      payload: opts.payload ?? (call as unknown as Record<string, unknown>),
    })
    .onConflictDoNothing({
      target: [callsTable.provider, callsTable.providerCallId],
    })
    .returning({ id: callsTable.id });

  if (inserted.length === 0) {
    // The call is already logged — a redelivery of the same call id. Normally a
    // pure no-op; if this copy happens to carry a transcript the stored row is
    // still missing, attach it defensively.
    if (provider === "cloudtalk" && (call.transcript || call.transcriptUrl)) {
      const [existing] = await tx
        .select({ id: callsTable.id, transcript: callsTable.transcript })
        .from(callsTable)
        .where(and(eq(callsTable.provider, "cloudtalk"), eq(callsTable.providerCallId, call.callId)))
        .limit(1);
      if (existing && !existing.transcript) {
        await storeOrFetchTranscript(tx, existing.id, call, connected);
        // A transcript arriving late makes the connected check final now.
        await moveLeadForCall(tx, existing.id);
      }
    }
    return {
      callId: call.callId,
      contactId: contact?.id ?? null,
      duplicate: true,
    };
  }

  // Mirror onto the timeline only when we matched a contact (activities need a
  // contact/deal subject). Notes are prioritized over the transcript.
  if (contact) {
    const activityId = await recordActivity(tx, {
      kind: "call",
      subjectType: openDeal ? "deal" : "contact",
      subjectId: openDeal ? openDeal.id : contact.id,
      contactId: contact.id,
      dealId: openDeal?.id ?? null,
      actorUserId: ownerId,
      title: renderCallTitle(direction, connected, call.talkTimeSec),
      body: call.aiNotes ?? call.aiSummary ?? call.note ?? null,
      durationMinutes: call.talkTimeSec > 0 ? Math.max(1, Math.round(call.talkTimeSec / 60)) : null,
      outcomeSummary: call.aiSummary?.slice(0, 500) ?? null,
      occurredAt: startedAt,
      payload: {
        source: provider,
        callId: call.callId,
        // The RESOLVED direction, not the raw field. The raw one is null in
        // exactly the template-gap case the default above exists to cover, so
        // the timeline entry disagreed with both the row and its own title.
        direction,
        recordingUrl: call.recordingUrl ?? call.voicemailUrl ?? null,
        // Which of their numbers it reached, for "via HQ line" on the timeline.
        via: match?.via,
      },
    });
    await tx.update(callsTable).set({ activityId }).where(eq(callsTable.id, callRowId));
  }

  // Somebody rang us and nobody picked up. Everything above this line has worked
  // for months — the row is written, correctly, and then nothing happens, because
  // every surface downstream reads ACTIVITIES and an unmatched call has none.
  // This is the one line that turns a row nobody sees into a task somebody does.
  //
  // Gated on the observable fact — inbound, not connected — and NOT on the
  // `event` discriminator: CloudTalk's live Automation is "call ended", which
  // sends no event kind, and production is carrying 28 such rows over 120 days.
  if (direction === "inbound" && !connected) {
    const { rescueMissedCall } = await import("@/modules/calls/rescue");
    const { getSettings } = await import("@/modules/settings/registry");
    await rescueMissedCall(
      tx,
      {
        callId: callRowId,
        externalNumber: call.externalNumber ?? null,
        contactId: contact?.id ?? null,
        // Whoever already owns this relationship, and otherwise unassigned in
        // the shared queue — the rule inbound leads already follow. NOT the
        // CloudTalk agent: nobody answered, so there is no agent, and `ownerId`
        // above is null on every one of these.
        //
        // Worth getting right rather than defaulting to null: an unowned task
        // gets no reminder and no morning digest (both scans require an owner),
        // so "unassigned" means the push is the only thing that fires.
        ownerId: openDeal?.ownerId ?? (contact ? await openLeadOwner(tx, contact.id) : null),
        blocklist: (await getSettings(tx)).missedCallBlocklist,
      },
      startedAt,
    );
  }

  // Another provider transcribes its own calls and sends the text later (Cape's `call.analyzed`): never fetch or
  // transcribe its audio here. Its call still moves the lead below, like any call.
  if (provider === "cloudtalk") {
    await storeOrFetchTranscript(tx, callRowId, call, connected);
    // If the transcript arrived inline, queue signal extraction now (gated + only
    // for connected calls); if it will be fetched, the fetch job queues it instead.
    await enqueueCallSignalExtraction(tx, {
      callId: callRowId,
      transcript: call.transcript,
      connected,
    });
  }
  // After the transcript is stored, so an inline one makes the connected check final.
  if (contact) await moveLeadForCall(tx, callRowId);

  return {
    callId: call.callId,
    contactId: contact?.id ?? null,
    duplicate: false,
  };
}

/**
 * Attach a transcript to a call: store the text directly when CloudTalk's
 * Transcription trigger sent it (`transcript`), else enqueue a best-effort fetch
 * of its `transcriptUrl` (the durable `call.fetch_transcript` job). No-op when
 * neither is present.
 */
async function storeOrFetchTranscript(
  tx: DbOrTx,
  callId: string,
  call: CloudtalkCall,
  /** Did anyone actually pick up? A call that did not connect has nothing to say. */
  connected: boolean,
): Promise<void> {
  if (call.transcript) {
    const transcript = call.transcript.slice(0, 200_000);
    // As the transcription jobs do: a call guessed `call_connected` from talk
    // time (a redelivery's stored row) that the text shows was a voicemail.
    const [row] = await tx
      .select({ outcome: callsTable.outcome })
      .from(callsTable)
      .where(eq(callsTable.id, callId))
      .limit(1);
    const corrected = reclassifyConnectedVoicemail(row?.outcome ?? null, transcript, await callOutcomeWords(tx));
    await tx
      .update(callsTable)
      .set({
        transcript,
        ...(corrected ? { outcome: corrected, connected: false } : {}),
        updatedAt: new Date(),
      })
      .where(eq(callsTable.id, callId));
    return;
  }
  // Prefer transcribing the audio recording ourselves (cheaper than CloudTalk's
  // transcript, and we own the pipeline). The "wav link" can arrive as either the
  // recording or the transcript URL, so accept whichever is present. Falls back to
  // the legacy text-transcript fetch when self-transcription is off.
  const audioUrl = call.recordingUrl ?? call.voicemailUrl ?? call.transcriptUrl ?? null;

  // Nobody answered — there is nothing to transcribe, and usually nothing to
  // fetch either.
  //
  // CloudTalk hands us a recording URL for EVERY call, answered or not, and for
  // an unanswered one there is no recording behind it. Every attempt 404s, which
  // `transcription.ts` correctly reads as "not ready yet" and retries — six
  // times over ~55 minutes — and then the job dies. On production that was 26
  // dead jobs in fourteen days and ~156 pointless fetches, against zero dead
  // jobs for connected calls.
  //
  // Those corpses are not harmless. `redriveUntranscribedCalls` filters on
  // `connected = true`, so it never clears them: they sit in the dead-letter
  // queue forever and bury the failures an operator actually needs to see.
  //
  // What this gives up is small and measured: 17 unanswered calls did produce a
  // transcript over the same period, averaging **60 characters** — the opening
  // words of a voicemail greeting — against 1,297 for a connected call. That is
  // not signal, and it was being fed to the call-signal extractor as though it
  // were. `enqueueCallSignalExtraction` below already gates on `connected` for
  // exactly this reason; this is the same rule applied one step earlier.
  //
  // An inline transcript is still stored above, because that costs nothing.
  //
  // A voicemail is the one unanswered call that DOES have audio behind its URL —
  // the caller recorded it — and it is the most useful thing on the whole rescue
  // task, because it is usually the only place they say their name and what they
  // want. The rule above is "a recording URL on an unanswered call is a 404
  // waiting to happen"; a `voicemail` event is the sender telling us it is not.
  const voicemail = call.event === "voicemail" || Boolean(call.voicemailUrl);
  if (!connected && !voicemail) return;

  if (features.callTranscription() && audioUrl) {
    await enqueueJob(
      tx,
      "call.transcribe",
      { callId, audioUrl },
      // 6 attempts: with the 1m/4m/9m/16m/25m backoff that's a ~55-minute window,
      // ample for CloudTalk to finish processing a recording that 404s right after
      // the call-ended webhook (see transcription.ts's not-ready-yet retry).
      { idempotencyKey: `call-transcribe:${callId}`, maxAttempts: 6 },
    );
    return;
  }
  if (call.transcriptUrl) {
    await enqueueJob(
      tx,
      "call.fetch_transcript",
      { callId, url: call.transcriptUrl },
      { idempotencyKey: `call-transcript:${callId}`, maxAttempts: 3 },
    );
  }
}
