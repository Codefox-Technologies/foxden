import { emitSuiteEvent } from "@/modules/suite-events/service";
import { and, desc, eq, gte, inArray, isNull, notInArray, sql as dsql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import {
  activities,
  auditEvents,
  contacts,
  deals,
  discoveryMeetings,
  leads,
  partnerUsers,
  pipelineMilestones,
  tasks,
} from "@/db/schema";
import { pruneSiteContacts } from "@/modules/companies/sites";
import { moveBackAnswer, recordActivity, recordStageChange, trackEvent, writeAudit } from "@/modules/activities/service";
import { assertPartnerCanBeCredited } from "@/modules/partners/attribution";
import { createOrMergeContact, findOrCreateCompany } from "@/modules/contacts/service";
import { createDeal } from "@/modules/deals/service";
import { addDealContact, convertChoices } from "@/modules/deals/contacts";
import { referralPartnerForLead } from "@/modules/partners/attribution";
import type { DealInput } from "@/modules/deals/validation";
import { notifyNewLead } from "@/modules/notifications/service";
import { enqueueJob } from "@/modules/jobs/service";
import { createFirstResponseTask, updateTask } from "@/modules/tasks/service";
import { getSettings, resolveLeadSource } from "@/modules/settings/registry";
import { isOfferedOption, offeredOptions, optionList } from "@/modules/settings/option-lists";
import {
  leadFurthestStep,
  moveLeadRows,
  record,
  recordMoveBack,
  recordOpeningStage,
  rekeyLeads,
  reworkMeetingSat,
  voidMeetingRows,
  voidMove,
  voidOutreachMove,
  voidTestLead,
} from "@/modules/milestones/service";
import { leadMoveStep } from "@/modules/milestones/steps";
import { stageLabel } from "./stage-labels";
import { OFF_LADDER_KEYS, STAGE_KEY, ladderOf } from "./stage-roles";
import { leadStages } from "@/modules/settings/option-lists";
import { catalogue } from "@/common/catalogue";
import { keepRefusals } from "@/modules/calls/blocked-numbers";
import { keepUnsubscribe } from "@/modules/messaging/unsubscribe";
import { renameLead, renameRecords } from "./noun";
import { carryLeadCustomValues, relinkRelations } from "@/modules/custom-fields/service";

export type Lead = typeof leads.$inferSelect;

/**
 * In order: new, outreach_attempted, contacted, discovery_booked, discovery_completed (shown as Discovery
 * sat). `converted` and `disqualified` are terminal. `nurture` is off this ladder, with its own ways in
 * and out: `nurtureLead`, `returnFromNurture` and `disqualifyLead`.
 */
export const LEAD_WORKING_STAGES = [
  STAGE_KEY.start,
  STAGE_KEY.attempted,
  STAGE_KEY.reached,
  STAGE_KEY.meeting_booked,
  STAGE_KEY.meeting_held,
] as const;
/** One of the above, or a stage an admin added. */
export type LeadWorkingStage = string;

/** Not converted, disqualified or parked; an admin's own stages are working ones. */
export function isWorkingStage(s: Lead["status"]): s is LeadWorkingStage {
  return !OFF_LADDER_KEYS.includes(s);
}

interface InboundLeadInput {
  firstName: string;
  lastName?: string;
  email?: string | null;
  phone?: string | null;
  hqPhone?: string | null;
  directPhone?: string | null;
  jobTitle?: string | null;
  linkedinUrl?: string | null;
  companyName?: string | null;
  brandId: string;
  source?: "website" | "outbound" | "referral" | "import" | "manual";
  sourceDetail?: string | null;
  // A plain string, as the column holds it. The lead source is checked against the workspace's list once one
  // is saved (`resolveLeadSource`); the company size is whatever the source said.
  leadSource?: string | null;
  vertical?: string | null;
  companySize?: string | null;
  location?: string | null;
  /** Raises the contact's Do Not Call flag; it can never lower it. */
  doNotCall?: boolean;
  companyWebsite?: string | null;
  /**
   * A lead born credited to a partner runs the same guard as `setPartnerAttribution`
   * (`assertPartnerCanBeCredited`). A refusal does not drop the lead: it lands unattributed and flagged,
   * with the reason on `sourceDetail`.
   */
  partnerId?: string | null;
  /** For the audit row. Never a `users` row. */
  actorPartnerUserId?: string | null;
  /** Why a claimed partner did not verify. The lead is still created, unattributed and flagged. */
  partnerTokenRefusal?: string | null;
  /** Fills the contact's notes when they are blank. */
  notes?: string | null;
  message?: string | null;
  /** A key of the language list; the webhook keeps only a listed one. */
  preferredLanguage?: string;
  receivedAt?: Date;
  /**
   * Ids the sender's own app gave this submission (`pampasResponseId`), kept on the timeline line so a suite
   * app's link can find the record (`modules/source-records`).
   */
  sourcePayload?: Record<string, unknown>;
  /** false for backfill imports, which must not flood today's queue. */
  createSlaTask?: boolean;
  /** Retroactive call relink and Gmail backfill for this person: on for single adds, off for bulk imports. */
  attributeHistory?: boolean;
  actorUserId?: string | null;
  /**
   * Set for reps adding by hand or by import; null for the website webhook, so inbound leads stay in the
   * shared inbox. A repeat enquiry that folds into an open lead never changes its owner.
   */
  ownerId?: string | null;
  /**
   * Always create a fresh lead. The webhook wants the fold; a CSV import does not, because it must be able
   * to correct the old record.
   */
  skipFold?: boolean;
  /**
   * For a reveal of somebody who already has a lead here, at any stage: keep it, write nothing onto it and
   * open no second one, because an agent on a schedule is handed the same people again. A disqualified
   * person is not reopened either.
   */
  keepExistingLead?: boolean;
  /**
   * "reject" (imports and manual create) refuses a duplicate person; "merge" is the default.
   * `allowDuplicate` is the "create anyway" override.
   */
  onDuplicate?: "merge" | "reject";
  allowDuplicate?: boolean;
  /**
   * A person already in the CRM: no contact is made or merged, so the contact fields above are only the
   * lead's words.
   */
  existingContact?: { contactId: string; companyId: string | null };
}

/**
 * A repeat message from a contact with an open lead becomes a note on it, not a duplicate. Never creates a
 * deal.
 */
/**
 * Null unless the account still exists and belongs to the credited partner: a missing byline is not worth
 * losing a lead over.
 */
async function resolvePartnerUser(
  tx: DbOrTx,
  partnerUserId: string | null | undefined,
  partnerId: string | null,
): Promise<string | null> {
  if (!partnerUserId) return null;
  const [row] = await tx
    .select({ id: partnerUsers.id, partnerId: partnerUsers.partnerId })
    .from(partnerUsers)
    .where(eq(partnerUsers.id, partnerUserId))
    .limit(1);
  if (!row) return null;
  return !partnerId || row.partnerId === partnerId ? row.id : null;
}

/**
 * The one rule for which open lead a new fact about a contact belongs to: the most recently created one
 * still being worked, a lead in Nurture included. Every caller must ask it, or two sources pick different
 * leads for one person.
 */
export async function openWorkingLead(tx: DbOrTx, contactId: string): Promise<Lead | undefined> {
  return (
    await tx
      .select()
      .from(leads)
      .where(
        and(
          eq(leads.contactId, contactId),
          notInArray(leads.status, [STAGE_KEY.converted, STAGE_KEY.disqualified]),
        ),
      )
      .orderBy(desc(leads.createdAt))
      .limit(1)
  )[0];
}

export async function createInboundLead(
  tx: DbOrTx,
  input: InboundLeadInput,
): Promise<{ contactId: string; leadId: string; createdLead: boolean }> {
  const receivedAt = input.receivedAt ?? new Date();
  const source = input.source ?? "website";
  // Before anything is written: a refusal here leaves no contact behind.
  const leadSource = await resolveLeadSource(tx, input.leadSource);

  const { contactId, companyId } = input.existingContact ?? await createOrMergeContact(tx, {
    firstName: input.firstName,
    lastName: input.lastName ?? "",
    email: input.email ?? undefined,
    phone: input.phone ?? undefined,
    hqPhone: input.hqPhone ?? undefined,
    directPhone: input.directPhone ?? undefined,
    jobTitle: input.jobTitle ?? undefined,
    linkedinUrl: input.linkedinUrl ?? undefined,
    companyName: input.companyName ?? undefined,
    location: input.location ?? undefined,
    doNotCall: input.doNotCall,
    preferredLanguage: input.preferredLanguage ?? "en",
    source,
    sourceDetail: input.sourceDetail ?? undefined,
    notes: input.notes ?? undefined,
  }, {
    attributeHistory: input.attributeHistory,
    actorUserId: input.actorUserId,
    onDuplicate: input.onDuplicate,
    allowDuplicate: input.allowDuplicate,
    companyWebsite: input.companyWebsite,
  });

  // Two enquiries at once would each find no open lead and each make one, and there is no lead row yet to
  // lock. Only inbound writers take this advisory lock, and a holder waits on row locks, never the reverse,
  // so it cannot deadlock with the lead mutators.
  await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext(${`lead-inbound:${contactId}`}))`);

  if (input.keepExistingLead) {
    const existing = (
      await tx
        .select({ id: leads.id })
        .from(leads)
        .where(eq(leads.contactId, contactId))
        .orderBy(desc(leads.createdAt))
        .limit(1)
    )[0];
    if (existing) return { contactId, leadId: existing.id, createdLead: false };
  }

  await trackEvent(tx, "lead_captured", {
    brandId: input.brandId,
    contactId,
    payload: { source },
  });

  // A repeat enquiry becomes a note on the open lead, which stays at its stage, Nurture included. Not for a
  // CSV import (skipFold).
  const openLead = input.skipFold ? undefined : await openWorkingLead(tx, contactId);
  // This instance's word for a lead goes into each template before a name does, never into the name.
  const { leadNoun, replyTaskSources } = await getSettings(tx);

  if (openLead) {
    await recordActivity(tx, {
      kind: "note",
      subjectType: "contact",
      subjectId: contactId,
      contactId,
      title: "New inbound message",
      body: input.message || null,
      occurredAt: receivedAt,
      payload: { leadId: openLead.id, source, ...input.sourcePayload },
    });
    // A partner referring somebody we already work is never credited automatically: `partner_id` is left alone
    // and a human is asked, because money hangs on it.
    if (input.partnerId && openLead.partnerId !== input.partnerId) {
      await tx
        .update(leads)
        .set({ partnerAttributionConflict: true })
        .where(eq(leads.id, openLead.id));
      await writeAudit(tx, {
        actorUserId: input.actorUserId ?? null,
        // Resolved, not trusted. Checked against the claimed partner, whose account makes the claim.
        actorPartnerUserId: await resolvePartnerUser(tx, input.actorPartnerUserId, input.partnerId ?? null),
        action: "lead.partner_conflict",
        entityType: "lead",
        entityId: openLead.id,
        before: { partnerId: openLead.partnerId },
        after: { claimedByPartnerId: input.partnerId, reason: "submission_on_existing_lead" },
      });
    }
    const t = catalogue("popups", { leadNoun });
    await notifyNewLead(
      tx,
      source,
      {
        title: t("repeatLead"),
        body: t("repeatLeadBody", { name: input.firstName }),
        url: `/leads/${openLead.id}`,
      },
      { event: "repeat_enquiry", ownerId: openLead.ownerId },
    );
    return { contactId, leadId: openLead.id, createdLead: false };
  }

  // The same guard the picker runs. A refusal leaves the lead unattributed and flagged rather than throwing
  // the referral away.
  let partnerId: string | null = null;
  let attributionRefusal: string | null = input.partnerTokenRefusal ?? null;
  if (input.partnerId) {
    try {
      await assertPartnerCanBeCredited(tx, input.partnerId, {
        contactId,
        companyId: companyId ?? null,
      });
      partnerId = input.partnerId;
    } catch (err) {
      attributionRefusal = err instanceof Error ? err.message : "partner_refused";
    }
  }

  const leadId = newId("lead");
  await tx.insert(leads).values({
    id: leadId,
    contactId,
    companyId: companyId ?? null,
    brandId: input.brandId,
    source,
    // The refusal's reason, so the row says why it is not credited.
    sourceDetail: attributionRefusal
      ? `${input.sourceDetail ?? "partner-referral"} (unattributed: ${attributionRefusal})`.slice(0, 200)
      : input.sourceDetail ?? null,
    // `||`: whitespace comes back from the guard as "", which means none.
    leadSource: leadSource || null,
    vertical: input.vertical ?? null,
    companySize: input.companySize ?? null,
    location: input.location ?? null,
    message: input.message ?? null,
    partnerId,
    partnerAttributionConflict: Boolean(attributionRefusal),
    ownerId: input.ownerId ?? null,
  });

  // The only insert into `leads`, in the same transaction.
  await emitSuiteEvent(tx, { type: "fennec.lead.created", subject: { leadId }, data: { source } });

  if (input.partnerId || input.partnerTokenRefusal) {
    await writeAudit(tx, {
      actorUserId: input.actorUserId ?? null,
      // Resolved, not trusted: `actor_partner_user_id` is a foreign key, so an id that no longer names a row
      // raises 23503 and rolls back the whole lead. Also stops the audit naming a person who has moved to
      // another partner.
      actorPartnerUserId: await resolvePartnerUser(tx, input.actorPartnerUserId, partnerId),
      action: partnerId ? "lead.partner_credited" : "lead.partner_refused",
      entityType: "lead",
      entityId: leadId,
      after: { partnerId: input.partnerId ?? null, refusal: attributionRefusal },
    });
  }

  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: contactId,
    contactId,
    actorUserId: input.actorUserId ?? null,
    title: renameLead("Lead captured", leadNoun),
    body: input.message || null,
    occurredAt: receivedAt,
    payload: { leadId, source, ...input.sourcePayload },
  });

  // The team's `lead_created` rules. A folded repeat enquiry returned above, so a lead is routed once.
  await enqueueJob(tx, "automation.evaluate", {
    trigger: "lead_created",
    leadId,
    contactId,
    ownerId: input.ownerId ?? null,
    brandId: input.brandId,
    source,
  });

  // Which channels get the reply task is the team's (`reply_task_sources`).
  const replyTask = input.createSlaTask !== false && replyTaskSources.includes(source);
  if (replyTask) {
    await createFirstResponseTask(tx, { contactId, receivedAt, leadNoun });
  }

  const who = `${input.firstName}${input.companyName ? ` (${input.companyName})` : ""}`;
  const t = catalogue("popups", { leadNoun });
  await notifyNewLead(
    tx,
    source,
    {
      title: t("newLead"),
      // The promise is the task's, so it is made only where a task was.
      body: replyTask ? t("newLeadReply", { who }) : who,
      url: `/leads/${leadId}`,
    },
    { event: "new_lead", ownerId: input.ownerId ?? null },
  );

  return { contactId, leadId, createdLead: true };
}

/**
 * Locks the lead and is idempotent: an already converted one returns its deal. createDeal is the only way
 * to make a deal. The contact always comes from the lead. A companyName is resolved, becomes the
 * opportunity's company and links the lead's contact to it; omitted, the lead's company stands.
 */
export async function qualifyLead(
  tx: DbOrTx,
  input: {
    leadId: string;
    /** Not read when joining `dealId`. */
    deal?: DealInput;
    companyName?: string | null;
    actorUserId: string;
    /** Join this open opportunity, at the lead's company or person, instead of creating one. */
    dealId?: string | null;
    /** Even though the company already has an open opportunity. */
    newOpportunity?: boolean;
    /** Other open leads at the company to put on the same opportunity. */
    bringLeadIds?: string[];
    /**
     * A person opened the opportunity themselves, so the lead goes with it from any open stage, as in
     * `addDealContact`.
     */
    direct?: boolean;
  },
  now = new Date(),
): Promise<string> {
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const lead = (await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1))[0];
  if (!lead) throw await leadRefusal(tx, "Lead not found");
  if (lead.status === STAGE_KEY.converted && lead.qualifiedDealId) return lead.qualifiedDealId;
  // "Can convert from here" on a stage's menu.
  const stages = await leadStages(tx);
  if (!input.direct && !stages.find((s) => s.key === lead.status)?.converts) {
    // By this instance's names. Only our words take its word for a lead; a stage's name is the operator's own.
    const settings = await getSettings(tx);
    const { leadStageLabels } = settings;
    const from = stages.filter((s) => s.converts).map((s) => stageLabel(leadStageLabels, s.key));
    const named = from.length > 1 ? `${from.slice(0, -1).join(", ")} or ${from[from.length - 1]}` : (from[0] ?? "");
    throw new LeadError(
      `${renameRecords("A lead converts to a deal only from the", settings)} ${named} stage (this one is at ${stageLabel(leadStageLabels, lead.status)}).`,
    );
  }

  // One opportunity per company unless somebody says otherwise. Joining is `addDealContact`, so the pipeline
  // still counts one.
  if (input.dealId && input.newOpportunity) throw new LeadError("Send dealId or newOpportunity, not both.");
  const { opportunities } = await convertChoices(tx, lead.id);
  if (input.dealId) {
    if (!opportunities.some((o) => o.id === input.dealId)) throw await notJoinable(tx, input.dealId);
    await addDealContact(tx, { dealId: input.dealId, leadId: lead.id, actorUserId: input.actorUserId });
    await bringAlong(tx, input.dealId, input.bringLeadIds, lead.id, input.actorUserId);
    return input.dealId;
  }
  if (!input.newOpportunity && opportunities.length > 0) {
    const named = opportunities.map((o) => `${o.id} "${o.title}"`).join(", ");
    throw new LeadError(
      `${opportunities.length === 1 ? "An opportunity is" : `${opportunities.length} opportunities are`} already open for this company or person: ${named}. ` +
        `Put this person on ${opportunities.length === 1 ? "it" : "one"} with dealId, or send newOpportunity: true for a separate one.`,
    );
  }
  if (!input.deal) throw new LeadError("Give the new opportunity a title and a pipeline, or a dealId to join.");

  // A typed or picked name links this lead's contact to it too, never siblings. No name keeps the lead's
  // company.
  let companyId = input.deal.companyId ?? lead.companyId ?? undefined;
  const chosenCompany = input.companyName?.trim();
  if (chosenCompany) {
    const previousCompanyId = (
      await tx
        .select({ companyId: contacts.companyId })
        .from(contacts)
        .where(eq(contacts.id, lead.contactId))
        .limit(1)
    )[0]?.companyId;
    companyId = await findOrCreateCompany(tx, chosenCompany);
    await tx
      .update(contacts)
      .set({ companyId, updatedAt: now })
      .where(eq(contacts.id, lead.contactId));
    // This writes `contacts.company_id`, so the person's stale site memberships have to be pruned here.
    if (previousCompanyId && previousCompanyId !== companyId) {
      await pruneSiteContacts(tx, {
        contactId: lead.contactId,
        fromCompanyId: previousCompanyId,
        actorUserId: input.actorUserId,
      });
    }
  }

  // The conversion counts for the opportunity's company, so the lead's milestone rows move there first, or
  // one company's funnel is split in two.
  if (companyId) await moveLeadRows(tx, lead.id, companyId);

  // The lead's partner, else the contact's, else the company's. Disagreeing sources still take the lead's,
  // but flag the deal below.
  const {
    partnerId: inheritedPartnerId,
    conflict: inheritedConflict,
    sources: partnerSources,
  } = await referralPartnerForLead(tx, lead, companyId);

  const dealId = await createDeal(
    tx,
    {
      ...input.deal,
      contactId: lead.contactId,
      companyId,
      // The lead's owner unless the conversion named one: `createDeal` refuses the Pulse handoff stage without
      // an owner. Here rather than in the form, so `qualify_lead` is covered too.
      ownerId: input.deal.ownerId ?? lead.ownerId ?? input.actorUserId,
    },
    {
      actorUserId: input.actorUserId,
      source: `lead_qualified:${lead.id}`,
      partnerId: inheritedPartnerId,
    },
  );

  // The deal and the contact take the lead's custom values where they have a matching field
  // (`carriedValues`).
  await carryLeadCustomValues(tx, { leadId: lead.id, dealId, contactId: lead.contactId, actorUserId: input.actorUserId });

  // Attaches this contact's deal-less activity to the new deal, only from this lead's own era (occurred_at
  // >= lead.createdAt), and never a partnership row (payload carries partnerLeadId): a contact can span
  // other workflows.
  await tx
    .update(activities)
    .set({ dealId })
    .where(
      and(
        eq(activities.contactId, lead.contactId),
        isNull(activities.dealId),
        gte(activities.occurredAt, lead.createdAt),
        dsql`(${activities.payload} IS NULL OR NOT (${activities.payload} ? 'partnerLeadId'))`,
      ),
    );

  // Never resolved silently: flag the deal and audit the disagreeing sources beside the partner that won.
  if (inheritedConflict) {
    await tx
      .update(deals)
      .set({ partnerAttributionConflict: true })
      .where(eq(deals.id, dealId));
    await writeAudit(tx, {
      actorUserId: input.actorUserId,
      action: "deal.partner_conflict",
      entityType: "deal",
      entityId: dealId,
      before: partnerSources,
      after: { resolvedPartnerId: inheritedPartnerId },
    });
  }

  await tx
    .update(leads)
    .set({
      status: STAGE_KEY.converted,
      qualifiedDealId: dealId,
      qualifiedAt: now,
      ownerId: input.deal.ownerId ?? lead.ownerId ?? null,
      decisionActorId: input.actorUserId,
      updatedAt: now,
    })
    .where(eq(leads.id, lead.id));

  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    dealId,
    actorUserId: input.actorUserId,
    title: renameRecords("Lead converted into an Opportunity", await getSettings(tx)),
    payload: { leadId: lead.id, dealId },
  });
  const auditId = await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "lead.converted",
    entityType: "lead",
    entityId: lead.id,
    before: { status: lead.status },
    after: { status: STAGE_KEY.converted, dealId, partnerId: inheritedPartnerId },
  });

  // With no company named, rows still keyed on the lead's own id move to its person's. Never writes a sat
  // row: that comes only from a meeting. Converted straight into Negotiation or lost, the deal proves that
  // step too.
  if (!companyId) await rekeyLeads(tx, { leadId: lead.id });
  const converted = { happenedAt: now, proof: "stage_move", proofRef: auditId, leadId: lead.id, dealId } as const;
  await record(tx, { ...converted, step: "opportunity" });
  await recordOpeningStage(tx, converted);

  await bringAlong(tx, dealId, input.bringLeadIds, lead.id, input.actorUserId);
  return dealId;
}

/** Missing, closed, or at another company. */
async function notJoinable(tx: DbOrTx, dealId: string): Promise<LeadError> {
  const [deal] = await tx.select({ status: deals.status }).from(deals).where(eq(deals.id, dealId)).limit(1);
  if (!deal) return new LeadError(`No opportunity ${dealId}: take the id from list_deals.`);
  if (deal.status !== "open") return new LeadError(`That opportunity is ${deal.status}; only an open one can be joined.`);
  return leadRefusal(tx, "That opportunity is not at this lead's company or person.");
}

/**
 * Each through `addDealContact`. Only open leads at the opportunity's company: anyone else is refused, so
 * nothing lands on the deal unseen.
 */
async function bringAlong(tx: DbOrTx, dealId: string, ids: string[] | undefined, leadId: string, actorUserId: string) {
  const wanted = [...new Set(ids ?? [])].filter((id) => id !== leadId);
  if (wanted.length === 0) return;
  const [deal] = await tx.select({ companyId: deals.companyId }).from(deals).where(eq(deals.id, dealId)).limit(1);
  const ok = deal?.companyId
    ? await tx
        .select({ id: leads.id })
        .from(leads)
        .innerJoin(contacts, eq(contacts.id, leads.contactId))
        .where(
          and(
            inArray(leads.id, wanted),
            notInArray(leads.status, [STAGE_KEY.converted, STAGE_KEY.disqualified]),
            dsql`coalesce(${leads.companyId}, ${contacts.companyId}) = ${deal.companyId}`,
          ),
        )
    : [];
  const refused = wanted.filter((id) => !ok.some((r) => r.id === id));
  if (refused.length) {
    throw await leadRefusal(tx, `Not an open lead at this opportunity's company: ${refused.join(", ")}.`);
  }
  for (const id of wanted) await addDealContact(tx, { dealId, leadId: id, actorUserId });
}

/**
 * When it really happened, and what proves it. Only a move that names a meeting writes Discovery sat.
 * Without a proof, the move's own audit row is the proof.
 */
export interface LeadMoveEvidence {
  at?: Date | null;
  meetingRef?: string | null;
  proof?: { kind: "call" | "email" | "manual"; ref: string } | null;
  /** The rung the evidence proves when that one is archived and the lead lands on another. */
  rung?: string;
}

/** Converted, disqualified and nurture leads are off the ladder and refused. */
export async function advanceLeadStatus(
  tx: DbOrTx,
  input: {
    leadId: string;
    to: LeadWorkingStage;
    /** Null when no human made the move; see `because`. */
    actorUserId: string | null;
    /**
     * Set by an automatic move, never by the stepper. Its cause goes on both the activity and the audit row,
     * so `after->>'source'` can list every such move.
     */
    because?: { title: string; source: string; payload?: Record<string, unknown> };
    /** Left out, it is recorded as null: nobody answered. */
    earlierMoveWasMistake?: boolean | null;
    evidence?: LeadMoveEvidence;
  },
  now = new Date(),
): Promise<void> {
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const lead = (await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1))[0];
  if (!lead) throw await leadRefusal(tx, "Lead not found");
  if (lead.status === input.to) return;
  if (!isWorkingStage(lead.status)) {
    throw await leadRefusal(tx, `A ${lead.status} lead can't change stage.`);
  }
  const before = lead.status;
  // A move back by hand carries the person's answer and the forward moves it undoes, read before its audit
  // row is written. An automatic move only goes forward and asks nobody. The order is the lead stage list's.
  const ladder = ladderOf(await leadStages(tx));
  const rank = (stage: string) => ladder.indexOf(stage);
  // Only a stage on the ladder: on the list, not archived, not ended or parked.
  if (!ladder.includes(input.to)) {
    const archived = (await leadStages(tx)).find((s) => s.key === input.to && !s.active);
    throw await leadRefusal(
      tx,
      archived
        ? `“${archived.label}” is archived, so no lead moves into it. Pick another stage, or restore it in “Edit list…” beside the Leads stage strip.`
        : `“${input.to}” is not a working lead stage; list_lead_stages names them.`,
    );
  }
  const answer =
    !input.because && rank(input.to) < rank(before)
      ? await moveBackAnswer(tx, {
          action: "lead.stage_changed",
          entityType: "lead",
          entityId: lead.id,
          key: "status",
          rank,
          target: input.to,
          earlierMoveWasMistake: input.earlierMoveWasMistake,
        })
      : null;
  await tx
    .update(leads)
    .set({
      status: input.to,
      updatedAt: now,
      // Stamp the discovery-sat moment on first entry only: working stages go both ways, so a bounce must not
      // re-stamp. A move that knows when the meeting was stamps that, not the click.
      ...(input.to === STAGE_KEY.meeting_held && !lead.discoveryCompletedAt
        ? { discoveryCompletedAt: input.evidence?.at ?? now }
        : {}),
    })
    .where(eq(leads.id, lead.id));
  const cause = input.because
    ? { source: input.because.source, ...(input.because.payload ?? {}) }
    : {};
  // A person's move into Discovery sat names its meeting, so a Yes back takes that Sat back too
  // (`takeBackSats`). Arctic's move names its recording, which stands.
  const satMeeting =
    !input.because && input.to === STAGE_KEY.meeting_held && rank(input.to) > rank(before)
      ? (input.evidence?.meetingRef ?? null)
      : null;
  // Both stages as the lead page names them. Only the prefix takes the instance's word for a lead; a stage
  // label is the operator's own.
  let title = input.because?.title;
  if (!title) {
    const { leadStageLabels, leadNoun } = await getSettings(tx);
    title = `${renameLead("Lead stage", leadNoun)}: ${stageLabel(leadStageLabels, before)} → ${stageLabel(leadStageLabels, input.to)}`;
  }
  const auditId = await recordStageChange(tx, {
    entity: "lead",
    entityId: lead.id,
    actorUserId: input.actorUserId,
    activity: {
      kind: "system",
      subjectType: "contact",
      subjectId: lead.contactId,
      contactId: lead.contactId,
      title,
      payload: { leadId: lead.id, ...cause },
    },
    before: { status: before },
    // `cause` first: a payload key called `status` must not overwrite the status, which reports trust and no
    // migration can reach.
    after: { ...cause, ...answer, ...(satMeeting ? { meetingId: satMeeting } : {}), status: input.to },
  });

  // A move back answered "it was a mistake" voids what the moves it undoes proved, and any move back then
  // proves the stage it lands on if nothing there counts (`recordMoveBack`). A forward move proves its step,
  // except a click into Discovery sat, which proves nothing without a meeting. An automatic outreach move is
  // voided on its own path (`voidOutreachMove`).
  if (answer?.earlierMoveMistake) {
    for (const undone of [...answer.undoes, ...answer.undoesMovesBack]) {
      await voidMove(tx, { auditId: undone, by: input.actorUserId }, now);
    }
    for (const undone of answer.undoes) await voidOutreachMove(tx, { auditId: undone, by: input.actorUserId }, now);
    await takeBackSats(tx, { leadId: lead.id, undoes: answer.undoes, by: input.actorUserId }, now);
  }
  const back = rank(input.to) < rank(before) ? leadMoveStep(input.to) : null;
  if (back) await recordMoveBack(tx, { step: back, auditId, at: now, leadId: lead.id });
  if (rank(input.to) > rank(before)) {
    // A meeting proves a booking as well as a sat discovery.
    const meetingRef = input.evidence?.meetingRef ?? null;
    const step = input.to === STAGE_KEY.meeting_held ? (meetingRef ? "discovery_sat" : null) : leadMoveStep(input.evidence?.rung ?? input.to);
    const proof = input.evidence?.proof;
    if (step) {
      await record(tx, {
        step,
        happenedAt: input.evidence?.at ?? now,
        proof: meetingRef ? "meeting" : (proof?.kind ?? "stage_move"),
        proofRef: meetingRef ?? proof?.ref ?? auditId,
        leadId: lead.id,
      });
    }
  }
}

const MOVE_WAS_MISTAKE = "The earlier move was a mistake.";

/**
 * For a Yes back: the Sat of the meeting a person's move named stops counting, with the rows it filled in.
 * A meeting written only to carry that Sat is removed; any other gets back its earlier outcome. A meeting
 * Arctic recorded keeps its Sat. The sat stamp becomes the earliest sat still counted, or none.
 */
async function takeBackSats(
  tx: DbOrTx,
  input: { leadId: string; undoes: string[]; by: string | null },
  now: Date,
): Promise<void> {
  if (input.undoes.length === 0) return;
  const moves = await tx
    .select({ after: auditEvents.after })
    .from(auditEvents)
    .where(inArray(auditEvents.id, input.undoes));
  const intoSat = moves.filter((m) => m.after?.status === STAGE_KEY.meeting_held);
  if (intoSat.length === 0) return;
  for (const { after } of intoSat) {
    const meetingId = after?.meetingId;
    if (typeof meetingId !== "string") continue;
    const [meeting] = await tx
      .select()
      .from(discoveryMeetings)
      .where(and(eq(discoveryMeetings.id, meetingId), eq(discoveryMeetings.leadId, input.leadId)))
      .limit(1);
    if (meeting?.outcome !== "sat" || meeting.recallMeetingId) continue;
    const [booked] = await tx
      .select({ id: pipelineMilestones.id })
      .from(pipelineMilestones)
      .where(
        and(
          eq(pipelineMilestones.step, "discovery_booked"),
          eq(pipelineMilestones.proof, "meeting"),
          eq(pipelineMilestones.proofRef, meeting.id),
        ),
      )
      .limit(1);
    if (!booked && !meeting.googleEventId) {
      await voidMeetingRows(tx, { meetingId: meeting.id, by: input.by, reason: MOVE_WAS_MISTAKE }, now);
      await tx.delete(discoveryMeetings).where(eq(discoveryMeetings.id, meeting.id));
      await writeAudit(tx, {
        actorUserId: input.by,
        action: "discovery_meeting.removed",
        entityType: "discovery_meeting",
        entityId: meeting.id,
        before: { leadId: input.leadId, scheduledAt: meeting.scheduledAt.toISOString(), outcome: "sat" },
        after: { reason: MOVE_WAS_MISTAKE },
      });
      continue;
    }
    await reworkMeetingSat(tx, { meetingId: meeting.id, leadId: input.leadId, satAt: null, by: input.by }, now);
    // From that save's audit row.
    const [marked] = await tx
      .select({ before: auditEvents.before })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.entityType, "discovery_meeting"),
          eq(auditEvents.entityId, meeting.id),
          eq(auditEvents.action, "discovery_meeting.outcome_set"),
          dsql`${auditEvents.after}->>'outcome' = 'sat'`,
        ),
      )
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
      .limit(1);
    const was = marked?.before ?? {};
    const text = (v: unknown) => (typeof v === "string" ? v : null);
    const outcome = text(was.outcome) && was.outcome !== "sat" ? text(was.outcome)! : "upcoming";
    const open = outcome === "upcoming" || outcome === "not_recorded";
    await tx
      .update(discoveryMeetings)
      .set({
        outcome,
        nextStep: open ? null : text(was.nextStep),
        suggestedOutcome: text(was.suggestedOutcome),
        ...(open ? { decidedAt: null, decidedBy: null } : {}),
        updatedAt: now,
      })
      .where(eq(discoveryMeetings.id, meeting.id));
    await writeAudit(tx, {
      actorUserId: input.by,
      action: "discovery_meeting.outcome_set",
      entityType: "discovery_meeting",
      entityId: meeting.id,
      before: { outcome: "sat" },
      after: { outcome, reason: MOVE_WAS_MISTAKE },
    });
  }
  await tx.execute(dsql`
    UPDATE leads SET discovery_completed_at = (
      SELECT min(happened_at) FROM pipeline_milestones
      WHERE lead_id = ${input.leadId} AND step = 'discovery_sat' AND voided_at IS NULL
    )
    WHERE id = ${input.leadId}`);
}

/** ownerId=null unassigns. Idempotent. A routing rule assigns with no actor. */
export async function assignLead(
  tx: DbOrTx,
  input: { leadId: string; ownerId: string | null; actorUserId: string | null },
  now = new Date(),
): Promise<void> {
  // Locked before it is read, so a second assignment compares against the owner the first one set.
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const lead = (await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1))[0];
  if (!lead) throw await leadRefusal(tx, "Lead not found");
  if ((lead.ownerId ?? null) === (input.ownerId ?? null)) return;

  await tx
    .update(leads)
    .set({ ownerId: input.ownerId, updatedAt: now })
    .where(eq(leads.id, lead.id));

  // An open first-response task still with the lead's previous owner (or nobody) moves to the new one. A
  // task somebody else took stays theirs.
  const replyTasks = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        eq(tasks.contactId, lead.contactId),
        eq(tasks.slaKind, "first_response"),
        isNull(tasks.completedAt),
        isNull(tasks.dismissedAt),
        lead.ownerId ? eq(tasks.ownerId, lead.ownerId) : isNull(tasks.ownerId),
      ),
    );
  for (const task of replyTasks) {
    await updateTask(tx, task.id, { ownerId: input.ownerId }, input.actorUserId);
  }

  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: renameLead(input.ownerId ? "Lead assigned" : "Lead unassigned", (await getSettings(tx)).leadNoun),
    payload: { leadId: lead.id, ownerId: input.ownerId },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "lead.assigned",
    entityType: "lead",
    entityId: lead.id,
    before: { ownerId: lead.ownerId },
    after: { ownerId: input.ownerId },
  });
}

/**
 * These fields live on the lead, not the contact: every reader shows the lead's copy. Only keys present
 * are written; "" clears to null. A lead source goes through `resolveLeadSource`.
 */
export async function updateLead(
  tx: DbOrTx,
  id: string,
  patch: {
    location?: string | null;
    leadSource?: string | null;
    vertical?: string | null;
    companySize?: string | null;
    /** Already resolved to an id by the caller; `null` detaches the company. */
    companyId?: string | null;
  },
  actorUserId: string,
  now = new Date(),
): Promise<void> {
  const before = (await tx.select().from(leads).where(eq(leads.id, id)).limit(1))[0];
  if (!before) throw await leadRefusal(tx, "Lead not found");
  const leadSource = await resolveLeadSource(tx, patch.leadSource, before.leadSource);

  await tx
    .update(leads)
    .set({
      ...(patch.location !== undefined ? { location: patch.location || null } : {}),
      ...(leadSource !== undefined ? { leadSource: leadSource || null } : {}),
      ...(patch.vertical !== undefined ? { vertical: patch.vertical || null } : {}),
      ...(patch.companySize !== undefined ? { companySize: patch.companySize || null } : {}),
      ...(patch.companyId !== undefined ? { companyId: patch.companyId } : {}),
      updatedAt: now,
    })
    .where(eq(leads.id, id));

  await writeAudit(tx, {
    actorUserId,
    action: "lead.updated",
    entityType: "lead",
    entityId: id,
    before: {
      location: before.location,
      leadSource: before.leadSource,
      vertical: before.vertical,
      companySize: before.companySize,
      companyId: before.companyId,
    },
    after: { ...patch, ...(leadSource !== undefined ? { leadSource } : {}) },
  });
  // A company linked to a lead takes the rows it had counted under its own id.
  if (patch.companyId) await rekeyLeads(tx, { leadId: id });
}

/**
 * A working lead or one in Nurture; a converted one cannot be. Idempotent. Keeps the stage the lead had
 * reached, worked out from the milestone log and never typed. From Nurture, its open come-back tasks are
 * done and named on the audit row.
 */
export async function disqualifyLead(
  tx: DbOrTx,
  input: {
    leadId: string;
    reason?: string | null;
    /** One the instance offers. */
    reasonCode?: string | null;
    actorUserId: string;
  },
  now = new Date(),
): Promise<void> {
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const lead = (await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1))[0];
  if (!lead) throw await leadRefusal(tx, "Lead not found");
  if (lead.status === STAGE_KEY.disqualified) return;
  if (lead.status === STAGE_KEY.converted) {
    throw await leadRefusal(tx, "A converted lead can't be disqualified.");
  }
  const reasonCode = input.reasonCode ?? null;
  if (reasonCode && !(await isOfferedOption(tx, "disqualify_reason", reasonCode))) {
    const keys = offeredOptions(await optionList(tx, "disqualify_reason")).map((o) => o.value);
    throw await leadRefusal(tx, `Choose one of the disqualify reasons offered: ${keys.join(", ")}.`);
  }
  const droppedAfterStep = await leadFurthestStep(tx, lead.id, now);
  // Dropped out of Nurture: its come-back date has nothing left to remind.
  const closedTaskIds = lead.status === STAGE_KEY.parked ? await closeComeBacks(tx, lead.contactId, input.actorUserId) : [];

  await tx
    .update(leads)
    .set({
      status: STAGE_KEY.disqualified,
      disqualifiedReason: input.reason?.trim().slice(0, 2000) || null,
      disqualifiedReasonCode: reasonCode,
      droppedAfterStep,
      disqualifiedAt: now,
      decisionActorId: input.actorUserId,
      updatedAt: now,
    })
    .where(eq(leads.id, lead.id));

  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: renameLead("Lead disqualified", (await getSettings(tx)).leadNoun),
    body: input.reason?.trim().slice(0, 500) || null,
    payload: { leadId: lead.id, reasonCode },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "lead.disqualified",
    entityType: "lead",
    entityId: lead.id,
    before: { status: lead.status },
    after: { status: STAGE_KEY.disqualified, reasonCode, droppedAfterStep, ...(closedTaskIds.length ? { closedTaskIds } : {}) },
  });
}

/** The reach steps, before anything was booked. */
export const REOPEN_STAGES = [STAGE_KEY.start, STAGE_KEY.attempted, STAGE_KEY.reached] as const satisfies readonly LeadWorkingStage[];
export type ReopenStage = (typeof REOPEN_STAGES)[number];

/**
 * null when it may. Only a lead disqualified with a reason whose role is `reopens`. A lead with no reason
 * code reads as `other`.
 */
export function reopenRefusal(
  lead: { status: string; disqualifiedReasonCode: string | null },
  contactDoNotCall: boolean,
  reasons: ReadonlyArray<{ key: string; label: string; role?: string | null }>,
): string | null {
  if (lead.status !== STAGE_KEY.disqualified) return `Only a disqualified lead can be reopened; this one is ${lead.status}.`;
  if (contactDoNotCall) {
    return "Its contact is flagged do-not-call, so this lead stays closed. Create a new contact for another person at the company (create_contact or lusha_person_lookup with importIfReady) instead.";
  }
  const code = lead.disqualifiedReasonCode || "other";
  const reason = reasons.find((r) => r.key === code);
  if (reason?.role === "reopens") return null;
  const reopening = reasons.filter((r) => r.role === "reopens").map((r) => r.label);
  return `It was disqualified as ${reason?.label ?? code}, a reason that does not reopen a lead${reopening.length ? `: only ${reopening.join(", ")} can` : ""}. A manager decides which reasons can (Can reopen, in Edit list beside the disqualify reason, or set_picklist_option).`;
}

/**
 * The disqualification stays on the activity and audit rows; the lead's own columns are cleared, because
 * the funnel reads `disqualified_at` beside the status. Audited as a stage change.
 */
export async function reopenLead(
  tx: DbOrTx,
  input: { leadId: string; reason: string; to?: ReopenStage; actorUserId: string | null },
  now = new Date(),
): Promise<{ status: ReopenStage; ownerId: string | null }> {
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const lead = (await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1))[0];
  if (!lead) throw await leadRefusal(tx, "Lead not found");
  const reason = input.reason.trim().slice(0, 2000);
  if (!reason) throw await leadRefusal(tx, "Say why this lead is being reopened: what changed (a new number, a new person).");
  const to = input.to ?? STAGE_KEY.start;
  if (!(REOPEN_STAGES as readonly string[]).includes(to)) throw await leadRefusal(tx, `A reopened lead goes back to ${REOPEN_STAGES.join(", ")}.`);
  const [contact] = await tx.select({ doNotCall: contacts.doNotCall }).from(contacts).where(eq(contacts.id, lead.contactId)).limit(1);
  const reasons = await optionList(tx, "disqualify_reason");
  const refusal = reopenRefusal(lead, Boolean(contact?.doNotCall), reasons);
  if (refusal) throw await leadRefusal(tx, refusal);

  const was = {
    status: lead.status,
    disqualifiedAt: lead.disqualifiedAt?.toISOString() ?? null,
    reasonCode: lead.disqualifiedReasonCode,
    reason: lead.disqualifiedReason,
    droppedAfterStep: lead.droppedAfterStep,
  };
  await tx
    .update(leads)
    .set({
      status: to,
      disqualifiedAt: null,
      disqualifiedReason: null,
      disqualifiedReasonCode: null,
      droppedAfterStep: null,
      decisionActorId: null,
      updatedAt: now,
    })
    .where(eq(leads.id, lead.id));
  const { leadStageLabels, leadNoun } = await getSettings(tx);
  const day = lead.disqualifiedAt ? lead.disqualifiedAt.toISOString().slice(0, 10) : "an earlier day";
  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: `${renameLead("Lead reopened", leadNoun)}: ${stageLabel(leadStageLabels, STAGE_KEY.disqualified)} → ${stageLabel(leadStageLabels, to)}`,
    body: `${reason.slice(0, 400)} (was disqualified on ${day}${was.reasonCode ? ` as ${reasons.find((r) => r.key === was.reasonCode)?.label ?? was.reasonCode}` : ""}${was.reason ? `: ${was.reason.slice(0, 200)}` : ""})`,
    payload: { leadId: lead.id, reopened: true, was },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "lead.stage_changed",
    entityType: "lead",
    entityId: lead.id,
    before: was,
    after: { reopened: true, reason, status: to },
  });
  return { status: to, ownerId: lead.ownerId ?? null };
}

/** A deliberate refusal, shown on the form and handed to an agent as written; any other error is scrubbed. */
export class LeadError extends Error {}

/**
 * In this instance's word for a lead. `text` must be ours, never anything a person typed: it is renamed
 * whole.
 */
export async function leadRefusal(tx: DbOrTx, text: string): Promise<LeadError> {
  return new LeadError(renameLead(text, (await getSettings(tx)).leadNoun));
}

/**
 * A converted lead is refused: it is where a deal came from. The contact goes too, only when this lead was
 * all that held it; if they asked not to be called or unsubscribed, that stays (`keepRefusals`,
 * `keepUnsubscribe`). Calls are never destroyed (ON DELETE SET NULL). Audited, also for the contact.
 */
export async function deleteLead(
  tx: DbOrTx,
  input: { leadId: string; actorUserId: string },
): Promise<{ deletedContact: boolean }> {
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const lead = (await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1))[0];
  if (!lead) throw await leadRefusal(tx, "Lead not found");
  if (lead.status === STAGE_KEY.converted) {
    throw await leadRefusal(tx, "A converted lead can't be deleted; it has an Opportunity.");
  }

  // Its milestone rows outlive it with the link emptied, which is also what marked them as test: void them
  // while the link is there.
  if (lead.isTest) {
    await voidTestLead(tx, { leadId: lead.id, by: input.actorUserId });
    // They would lose that link the same way, and count as real.
    await tx.delete(discoveryMeetings).where(eq(discoveryMeetings.leadId, lead.id));
  }
  await tx.delete(leads).where(eq(leads.id, lead.id));
  // Fields linking to it are cleared.
  await relinkRelations(tx, "lead", [lead.id], null, input.actorUserId);

  const kept = await tx.execute<{ keep: number }>(dsql`
    SELECT (
      (SELECT count(*) FROM leads WHERE contact_id = ${lead.contactId})
      + (SELECT count(*) FROM deals WHERE contact_id = ${lead.contactId})
      + (SELECT count(*) FROM partner_leads WHERE contact_id = ${lead.contactId})
      + (SELECT count(*) FROM partners WHERE contact_id = ${lead.contactId})
      -- Somebody added to an opportunity as a second person is not an orphan.
      -- Without this, deleting an unrelated open lead deletes the contact, and
      -- deal_contacts cascades them off the opportunity with no trace.
      + (SELECT count(*) FROM deal_contacts WHERE contact_id = ${lead.contactId})
    )::int AS keep
  `);
  const deletedContact = Number(kept[0]?.keep ?? 0) === 0;
  if (deletedContact) {
    // A no to calls outlives the record: it stays as their own numbers, so importing them again rings nobody.
    await keepRefusals(tx, lead.contactId, input.actorUserId);
    // So does a no to email, as a code of their address.
    await keepUnsubscribe(tx, lead.contactId);
    // Cascades activities, tasks and messages; calls keep their rows (SET NULL).
    await tx.delete(contacts).where(eq(contacts.id, lead.contactId));
    await relinkRelations(tx, "contact", [lead.contactId], null, input.actorUserId);
    await writeAudit(tx, {
      actorUserId: input.actorUserId,
      action: "contact.deleted",
      entityType: "contact",
      entityId: lead.contactId,
      before: { viaLeadId: lead.id },
    });
  }

  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "lead.deleted",
    entityType: "lead",
    entityId: lead.id,
    before: { status: lead.status, contactId: lead.contactId, isTest: lead.isTest },
    after: { deletedContact },
  });

  return { deletedContact };
}

import { closeComeBacks } from "./nurture";
export { nurtureLead, returnFromNurture, undoReturnFromNurture } from "./nurture";

/**
 * A person with an open lead converts it onto the new opportunity, so they are never counted as a lead and
 * a contact at once.
 */
export async function createDealForPerson(
  tx: DbOrTx,
  deal: DealInput,
  opts: { actorUserId: string; source: string },
): Promise<string> {
  const open = await openWorkingLead(tx, deal.contactId);
  if (!open) return createDeal(tx, deal, opts);
  return qualifyLead(tx, { leadId: open.id, deal, actorUserId: opts.actorUserId, newOpportunity: true, direct: true });
}
