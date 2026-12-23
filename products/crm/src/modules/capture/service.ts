import { and, eq, inArray, notInArray, or, sql as dsql } from "drizzle-orm";
import { newId } from "@/common/ids";
import { normalizeEmail, normalizePhone } from "@/common/normalize";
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
import { fileBooking, takeHeldBooking } from "@/modules/integrations/arctic/booking";
import { activeUserByEmail, beginMeetingMoves, moveLeadForMeeting } from "@/modules/leads/meeting-moves";
import { moveLeadForCall } from "@/modules/leads/outreach";
import { defaultPipeline } from "@/modules/pipelines/service";
import { intakeLeadSource } from "@/modules/settings/registry";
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
 * `corsac` is the suite's `document.completed`; `corsac_activity` is Corsac's public webhook system, a
 * separate trust relationship with its own secret and key namespace.
 */
export type WebhookSource =
  | "website"
  | "recall"
  | "cloudtalk"
  | "corsac"
  | "corsac_activity"
  | "cape"
  | "library"
  | "growth";

/**
 * One transaction for the delivery and its job. A replay (same source and idempotency key) is a silent
 * no-op and returns null.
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

export async function processDelivery(tx: DbOrTx, deliveryId: string): Promise<void> {
  const delivery = (await tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, deliveryId)).limit(1))[0];
  // `skipped` is as final as `processed`: re-deciding a skipped view days later would put a stale line on a
  // deal and ring its owner.
  if (!delivery || delivery.status === "processed" || delivery.status === "skipped") return;

  try {
    let skipped: string | null = null;
    if (delivery.source === "website") {
      const lead = websiteLeadSchema.parse(delivery.payload);
      await processWebsiteLead(tx, lead, { extras: websiteExtras(delivery.payload) });
    } else if (delivery.source === "recall" && isArcticBooking(delivery.payload)) {
      // A guest who booked a time is filed as an inbound lead, with no callback task: they already have a
      // meeting in the diary.
      const { lead, sourceDetail, booking } = arcticBookingLead(delivery.payload);
      await processWebsiteLead(tx, lead, { sourceDetail, createSlaTask: false });
      await fileBooking(tx, booking, { onlyNew: true });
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
    } else if (delivery.source === "growth") {
      const { processGrowthTimeline } = await import("./growth-timeline");
      const outcome = await processGrowthTimeline(tx, delivery.payload);
      if ("skipped" in outcome) skipped = outcome.skipped;
    } else if (delivery.source === "cloudtalk") {
      const call = cloudtalkCallSchema.parse(normalizeCloudtalkPayload(delivery.payload as Record<string, unknown>));
      await processCloudtalkCall(tx, call);
    } else {
      throw new Error(`Unknown webhook source: ${delivery.source}`);
    }
    // The reason is kept where an operator looking at the delivery log will find it.
    await tx
      .update(webhookDeliveries)
      .set({ status: skipped ? "skipped" : "processed", processedAt: new Date(), error: skipped })
      .where(eq(webhookDeliveries.id, deliveryId));
  } catch (err) {
    // On a separate connection, not `tx`: this handler rethrows so the outbox can retry, which rolls `tx` back
    // and would leave the delivery on `pending` for ever. Lazy import, so importing this module's pure
    // functions never starts the DB client.
    const { db } = await import("@/db/client");
    await db
      .update(webhookDeliveries)
      .set({
        status: "failed",
        error: err instanceof Error ? err.message.slice(0, 2000) : String(err),
      })
      // Another worker may have committed this delivery as `processed` after this attempt's lease was reaped:
      // that success must not be overwritten by `failed`.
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
 * Makes a lead, not a deal. The brand comes from the default pipeline. `createSlaTask: false` is for a
 * one-time backlog import.
 */
export async function processWebsiteLead(
  tx: DbOrTx,
  lead: WebsiteLead,
  opts: {
    sourceDetail?: string;
    createSlaTask?: boolean;
    source?: "website" | "referral";
    /** The keys beyond the schema's (`websiteExtras`), stored in the lead's custom fields of the same key. */
    extras?: Record<string, unknown>;
  } = {},
): Promise<{ contactId: string; leadId: string; createdLead: boolean }> {
  if (!lead.email && !lead.phone?.trim()) throw new Error("A website lead needs an email or a phone number");
  // The sender's own two fields win when it has them.
  const split = splitName(lead.name);
  const firstName = lead.firstName?.trim() || split.firstName;
  const lastName = lead.lastName?.trim() || split.lastName;

  const pipeline = await defaultPipeline(tx);
  if (!pipeline) throw new Error("This instance has no pipeline; run npm run db:bootstrap on its server to set one up.");

  // Counted here, in this transaction, not at the door: fifty submissions posted in one second would all be
  // counted against zero there. The delivery row stays as the record of what was attempted. Thrown, so the
  // job is not marked processed.
  if (lead.partnerId && (await partnerOverQuota(tx, lead.partnerId))) {
    throw new Error("partner_over_quota");
  }

  // A partner who does not have the referred person's address leaves their own in the form. Their own email
  // or mobile must never identify the person they refer, or the referral is filed on the partner's record.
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
    vertical: lead.vertical ?? undefined,
    companySize: lead.companySize ?? undefined,
    location: lead.location ?? undefined,
    // Once the workspace has saved its lead sources, the sender's word is kept only when it is one of them: an
    // enquiry is never refused over a label.
    leadSource: (await intakeLeadSource(tx, lead.leadSource)) ?? undefined,
    companyWebsite: lead.website ?? undefined,
    brandId: pipeline.brandId,
    // A submission with a partner token is a referral, and the source is forced here rather than offered on
    // the form, where it could be mislabelled.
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

  // A lead already here keeps the values it has. The referral mail goes out only when a lead was created: a
  // folded submission sends the repeat-inbound notification instead. A job, so a provider outage is retried
  // and no mail call is made inside the delivery's transaction.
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
    // The pop-up is not the job's, or it would go out again on every retry of the mail. The tag makes a repeat
    // replace the one already showing.
    const referral = await referralAlertFor(tx, result.leadId);
    if (referral) {
      await notifyNewLead(
        tx,
        "referral",
        { ...referralPushPayload(referral.alert), url: `/leads/${result.leadId}`, tag: `referral:${result.leadId}` },
        // A website referral has no owner yet: a rule that tells the owner tells the admins.
        { event: "referral", ownerId: null },
      );
    }
  }
  return result;
}

/**
 * `values` fit the lead custom field of the same key; `ignored` are the keys dropped, which the door
 * answers so a sender sees what was not kept. A lead is never refused over them.
 */
export async function leadExtras(db: DbOrTx, extras: Record<string, unknown>): Promise<{ values: Record<string, unknown>; ignored: string[] }> {
  const values: Record<string, unknown> = {};
  const ignored: string[] = [];
  if (Object.keys(extras).length === 0) return { values, ignored };
  const fields = new Map((await activeCustomFields(db, "lead")).map((f) => [f.key, f]));
  for (const [key, value] of Object.entries(extras)) {
    const field = fields.get(key);
    // A relation field is not taken from a sender.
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

export function renderRecallBody(meeting: RecallMeeting): string {
  const parts: string[] = [];
  if (meeting.summary?.tldr) parts.push(meeting.summary.tldr.trim());
  if (meeting.summary?.decisions?.length) {
    parts.push("Decisions:\n" + meeting.summary.decisions.map((d) => `• ${d}`).join("\n"));
  }
  // No task of ours, and worth reading before the next call.
  const whose = actionItemOwners(meeting.attendees);
  const items = meeting.summary?.actionItems ?? [];
  const theirs = items.filter((item) => whose(item.owner)?.external);
  if (theirs.length) parts.push("They will:\n" + theirs.map((item) => `• ${item.text} (${item.owner})`).join("\n"));
  // Not tasks: written here so a person with no open deal still shows them. The deal's card shows them as
  // they stand in Arctic now.
  const ours = items.filter((item) => !whose(item.owner)?.external);
  if (ours.length) parts.push("We will:\n" + ours.map((item) => `• ${item.text}${item.owner ? ` (${item.owner})` : ""}`).join("\n"));
  if (meeting.summary?.topics?.length) {
    parts.push(`Topics: ${meeting.summary.topics.join(", ")}`);
  }
  // The timeline draws "Open in Meetings" from the payload, so the address is not printed here too.
  return parts.join("\n\n");
}

/**
 * Any signed-in user may delete any meeting. Its timeline entries go (one per matched contact); the row in
 * `webhook_deliveries` stays, as the record of what Arctic sent. Returns how many entries were removed.
 */
export async function deleteMeeting(tx: DbOrTx, meetingId: string): Promise<{ activities: number }> {
  const acts = await tx
    .delete(activitiesTable)
    .where(dsql`${activitiesTable.payload}->>'recallMeetingId' = ${meetingId}`)
    .returning({ id: activitiesTable.id });
  return { activities: acts.length };
}

/**
 * Its activities leave every timeline, and the stored delivery goes too, with the transcript it held. That
 * also frees the meeting's key, so sharing it again later arrives as a new meeting instead of a replay.
 */
export async function withdrawArcticMeeting(tx: DbOrTx, meetingId: string): Promise<void> {
  await deleteMeeting(tx, meetingId);
  await tx
    .delete(webhookDeliveries)
    .where(and(eq(webhookDeliveries.source, "recall"), eq(webhookDeliveries.idempotencyKey, `recall:${meetingId}`)));
}

/**
 * Arctic writes the owner as a full name, a first name or an address. Null when nobody, or more than one
 * person, answers to it: nobody is guessed.
 */
export function actionItemOwners<A extends { email: string; name?: string | null }>(attendees: readonly A[]): (owner: string | null | undefined) => A | null {
  const plain = (v: string | null | undefined) => (v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return (owner) => {
    const said = plain(owner);
    if (!said) return null;
    const only = (found: A[]) => (found.length === 1 ? found[0]! : null);
    return (
      only(attendees.filter((a) => plain(a.email) === said || plain(a.name) === said)) ??
      only(attendees.filter((a) => plain(a.name).split(" ")[0] === said))
    );
  };
}

/**
 * External attendees are matched by normalized email, and an unknown one never creates a contact. No task
 * is made here, because a copy of an action item drifts from Arctic's: `modules/meetings/agreed.ts` makes
 * a task from one when a person asks.
 */
export async function processRecallMeeting(
  tx: DbOrTx,
  meeting: RecallMeeting,
): Promise<{ matchedContacts: number }> {
  const externalEmails = [
    ...new Set(
      meeting.attendees
        .filter((a) => a.external)
        .map((a) => normalizeEmail(a.email))
        .filter((e): e is string => Boolean(e)),
    ),
  ];
  // A booked meeting belongs to whom it was booked for, whatever address they joined with.
  const booked = meeting.bookingId ? await takeHeldBooking(tx, meeting.bookingId) : null;
  const filedBefore = meeting.bookingId
    ? await tx
        .select({ contactId: activitiesTable.contactId })
        .from(activitiesTable)
        .where(and(dsql`${activitiesTable.payload}->>'source' = 'recall'`, dsql`${activitiesTable.payload}->>'bookingId' = ${meeting.bookingId}`))
    : [];
  const bookedFor = [booked, ...filedBefore].map((b) => b?.contactId).filter((id): id is string => Boolean(id));
  if (externalEmails.length === 0 && bookedFor.length === 0) return { matchedContacts: 0 };

  const matched = await tx
    .select()
    .from(contacts)
    .where(or(inArray(contacts.normalizedEmail, externalEmails), inArray(contacts.id, bookedFor)));
  if (matched.length === 0) return { matchedContacts: 0 };

  const participants = meeting.attendees.map((a) => a.name || a.email);
  const occurredAt = new Date(meeting.startedAt);
  const body = renderRecallBody(meeting);

  // Arctic notifies twice per meeting, and the second delivery (with the AI summary) updates the activity in
  // place. `actionItemsTasked` marks an older meeting whose items all became tasks on arrival; it,
  // `itemTasks` and the follow-up sent must be carried over.
  const existing = await tx
    .select()
    .from(activitiesTable)
    .where(dsql`${activitiesTable.payload}->>'recallMeetingId' = ${meeting.meetingId}`);
  const priorTasked = existing.some((a) => (a.payload as Record<string, unknown> | null)?.actionItemsTasked === true);
  const itemTasks = existing.map((a) => (a.payload as Record<string, unknown> | null)?.itemTasks).find((v) => v && typeof v === "object") ?? null;
  const followUp = existing.map((a) => (a.payload as Record<string, unknown> | null)?.followUp).find((v) => v && typeof v === "object") ?? null;

  // The recording shows the discovery was held, so it moves the lead. The move rides the branch that inserts
  // the activity, so the second delivery is a no-op.
  const run = await beginMeetingMoves(tx);
  // An address that belongs to nobody here leaves the move unattributed rather than inventing a rep.
  const organiser = run.gate.enabled ? await activeUserByEmail(tx, meeting.organizerEmail) : null;

  for (const contact of matched) {
    const openDeal = booked?.dealId && booked.contactId === contact.id ? { id: booked.dealId } : await openDealForContact(tx, contact.id);

    const payload = {
      source: "recall",
      ...(meeting.bookingId ? { bookingId: meeting.bookingId } : {}),
      recallMeetingId: meeting.meetingId,
      recallUrl: meeting.recallUrl ?? null,
      platform: meeting.platform ?? null,
      ...(priorTasked ? { actionItemsTasked: true } : {}),
      ...(itemTasks ? { itemTasks } : {}),
      ...(followUp ? { followUp } : {}),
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
      // Asked even while the moves are off or capped: it says why it did not move, and the recording still
      // proves the discovery sat.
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
  }

  return { matchedContacts: matched.length };
}

/**
 * One lead per external attendee not already in the CRM, then {@link processRecallMeeting} again so the
 * meeting lands on their timeline. A person decides this; the match-only rule stays. Idempotent.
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
    // Anyone already in the CRM: a second click, or an earlier partial match.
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

  // They are contacts now, so the meeting lands on their timeline.
  const { matchedContacts } = await processRecallMeeting(tx, meeting);
  return { createdLeadIds, matchedContacts };
}

/** Case-insensitive. */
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
 * The rep a call-back task lands on when the caller is known but has no deal. A lead in Nurture is live
 * too: `openWorkingLead` is the one rule for which lead that is.
 */
async function openLeadOwner(tx: DbOrTx, contactId: string): Promise<string | null> {
  return (await openWorkingLead(tx, contactId))?.ownerId ?? null;
}

/** "Outbound call · 4m 30s". */
function renderCallTitle(direction: "inbound" | "outbound", connected: boolean, talkTimeSec: number): string {
  const dir = direction === "inbound" ? "Inbound call" : "Outbound call";
  if (!connected) return `${dir} · no answer`;
  const mins = Math.floor(talkTimeSec / 60);
  const secs = talkTimeSec % 60;
  return `${dir} · ${mins > 0 ? `${mins}m ${secs}s` : `${secs}s`}`;
}

/**
 * An unknown number never creates a contact: the call is still logged, to link later. It moves a lead
 * forward (`moveLeadForCall`), never a deal stage. Idempotent on the call id via `calls_provider_call_uq`.
 */
/**
 * What another provider (Cape) settles itself when it reuses this ingest. Absent means CloudTalk's
 * behaviour.
 */
interface CallIngestOptions {
  /** With the call id, the idempotency key. Default `cloudtalk`. */
  provider?: "cloudtalk" | "cape";
  /** Used when it exists, else the phone match. */
  contactId?: string | null;
  /** Skips the CloudTalk disposition, transcript and talk-time rules. */
  outcome?: CallOutcome;
  /** Instead of start plus talk seconds. */
  endedAt?: Date | null;
  /** The raw body to keep, when it is not `call` itself. */
  payload?: Record<string, unknown>;
}

export async function processCloudtalkCall(
  tx: DbOrTx,
  call: CloudtalkCall,
  opts: CallIngestOptions = {},
): Promise<{ callId: string; contactId: string | null; duplicate: boolean }> {
  const provider = opts.provider ?? "cloudtalk";
  // CloudTalk sometimes posts `direction` as null, and a soft field must never dead-letter a real call, so
  // it is defaulted: a missed call or voicemail is somebody ringing us (inbound), anything else is outbound.
  // An explicit `direction` always wins.
  const direction: "inbound" | "outbound" =
    call.direction ?? (call.event === "missed" || call.event === "voicemail" ? "inbound" : "outbound");

  const ownerId = await findUserIdByEmail(tx, call.agentEmail);
  // A body that omits the start time falls back to receipt time, minutes after the call.
  const startedAt = call.startedAt ? new Date(call.startedAt) : new Date();
  // `matchCallNumber` decides whose number it is. A contact the sender named exactly wins when it exists.
  const named = opts.contactId
    ? ((await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, opts.contactId)).limit(1))[0] ?? null)
    : null;
  const match = named ? null : await matchCallNumber(tx, { number: call.externalNumber, ownerId, at: startedAt });
  const contact = named ?? (match ? { id: match.contactId } : null);

  // Missed and voicemail are no_answer from the event itself. Otherwise CloudTalk's disposition when it maps
  // to one of ours, else the transcript, else talk time, since the transcript is not ready at ingest. Talk
  // time only says somebody picked up; whether that was a conversation is `isConnectedCall`'s rule
  // (`connected_call_seconds`).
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
  // `connected` follows the outcome: a voicemail is not a connection.
  const connected = isConnectedOutcome(outcome, roles);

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
      // CloudTalk's disposition if it maps to one of ours, else derived from whether the call was answered.
      outcome,
      connected,
      startedAt,
      // CloudTalk maps `endedAt` to the talk time, so derive it: start plus talk seconds. Null when nothing
      // connected.
      endedAt:
        opts.endedAt !== undefined
          ? opts.endedAt
          : call.talkTimeSec > 0
            ? new Date(startedAt.getTime() + call.talkTimeSec * 1000)
            : null,
      talkTimeSec: call.talkTimeSec,
      aiSummary: call.aiSummary ?? null,
      aiNotes: call.aiNotes ?? null,
      // A voicemail is the recording of this call, so storing it here puts it on the same transcription path.
      recordingUrl: call.recordingUrl ?? call.voicemailUrl ?? null,
      transcriptUrl: call.transcriptUrl ?? null,
      payload: opts.payload ?? (call as unknown as Record<string, unknown>),
    })
    .onConflictDoNothing({
      target: [callsTable.provider, callsTable.providerCallId],
    })
    .returning({ id: callsTable.id });

  if (inserted.length === 0) {
    // A redelivery of the same call id: a no-op, unless this copy carries a transcript the stored row is
    // missing.
    if (provider === "cloudtalk" && (call.transcript || call.transcriptUrl)) {
      const [existing] = await tx
        .select({ id: callsTable.id, transcript: callsTable.transcript })
        .from(callsTable)
        .where(and(eq(callsTable.provider, "cloudtalk"), eq(callsTable.providerCallId, call.callId)))
        .limit(1);
      if (existing && !existing.transcript) {
        await storeOrFetchTranscript(tx, existing.id, call, connected);
        // A transcript arriving late makes the connected check final.
        await moveLeadForCall(tx, existing.id);
      }
    }
    return {
      callId: call.callId,
      contactId: contact?.id ?? null,
      duplicate: true,
    };
  }

  // Only when a contact matched: an activity needs a subject. Notes come before the transcript.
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
        // The resolved direction, not the raw field, which can be null.
        direction,
        recordingUrl: call.recordingUrl ?? call.voicemailUrl ?? null,
        via: match?.via,
      },
    });
    await tx.update(callsTable).set({ activityId }).where(eq(callsTable.id, callRowId));
  }

  // Gated on inbound and not connected, not on `event`: CloudTalk's "call ended" automation sends no event
  // kind. A call Cape recorded raises no task, because Cape's Follow-ups holds the one to-do; the person
  // whose caller it is is told instead.
  if (direction === "inbound" && !connected && provider === "cape") {
    const { tellOwnerCapeHasIt } = await import("@/modules/calls/rescue");
    const { getSettings } = await import("@/modules/settings/registry");
    await tellOwnerCapeHasIt(
      tx,
      {
        externalNumber: call.externalNumber ?? null,
        contactId: contact?.id ?? null,
        ownerId: openDeal?.ownerId ?? (contact ? await openLeadOwner(tx, contact.id) : null),
        blocklist: (await getSettings(tx)).missedCallBlocklist,
      },
      startedAt,
    );
  } else if (direction === "inbound" && !connected) {
    const { rescueMissedCall } = await import("@/modules/calls/rescue");
    const { getSettings } = await import("@/modules/settings/registry");
    await rescueMissedCall(
      tx,
      {
        callId: callRowId,
        externalNumber: call.externalNumber ?? null,
        contactId: contact?.id ?? null,
        // Whoever owns this relationship, otherwise unassigned. Not the CloudTalk agent: nobody answered, so there
        // is none. An unowned task gets no reminder and no morning digest.
        ownerId: openDeal?.ownerId ?? (contact ? await openLeadOwner(tx, contact.id) : null),
        blocklist: (await getSettings(tx)).missedCallBlocklist,
      },
      startedAt,
    );
  }

  // Another provider sends its own text later: never fetch or transcribe its audio here. Its call still
  // moves the lead below.
  if (provider === "cloudtalk") {
    await storeOrFetchTranscript(tx, callRowId, call, connected);
    // If the transcript will be fetched, the fetch job queues this instead.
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
 * Stores an inline transcript, else enqueues the fetch of its `transcriptUrl`. A no-op when neither is
 * present.
 */
async function storeOrFetchTranscript(
  tx: DbOrTx,
  callId: string,
  call: CloudtalkCall,
  /** A call that did not connect has nothing to say. */
  connected: boolean,
): Promise<void> {
  if (call.transcript) {
    const transcript = call.transcript.slice(0, 200_000);
    // A call guessed `call_connected` from talk time that the text shows was a voicemail.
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
  // The "wav link" can arrive as either the recording or the transcript URL. Falls back to the text
  // transcript fetch when our own transcription is off.
  const audioUrl = call.recordingUrl ?? call.voicemailUrl ?? call.transcriptUrl ?? null;

  // CloudTalk sends a recording URL for every call, but behind an unanswered one there is no recording: each
  // attempt answers 404, reads as "not ready yet" and is retried until the job dies. So only a connected
  // call is transcribed, or a voicemail, which does have audio. An inline transcript is still stored above.
  const voicemail = call.event === "voicemail" || Boolean(call.voicemailUrl);
  if (!connected && !voicemail) return;

  if (features.callTranscription() && audioUrl) {
    await enqueueJob(
      tx,
      "call.transcribe",
      { callId, audioUrl },
      // With the 1m/4m/9m/16m/25m backoff, about 55 minutes for CloudTalk to finish the recording.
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
