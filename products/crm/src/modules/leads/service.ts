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
import { completeTask, createFirstResponseTask, createTask, reopenTask, updateTask } from "@/modules/tasks/service";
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
import { stageSql } from "./stage-sql";
import { leadStages } from "@/modules/settings/option-lists";
import { catalogue } from "@/common/catalogue";
import { renameLead, renameRecords } from "./noun";
import { carryLeadCustomValues, relinkRelations } from "@/modules/custom-fields/service";

export type Lead = typeof leads.$inferSelect;

/**
 * Lead sales pipeline: a rep works a lead through these stages (logging comms as
 * they go) before it converts. Convert-to-a-deal only happens from
 * `discovery_completed` (shown as Discovery sat); `converted` and `disqualified`
 * are terminal.
 *   new → outreach_attempted → contacted → discovery_booked → discovery_completed → converted
 *                              ↘ disqualified (from any working stage)
 *
 * `nurture` (parked, to come back to later) is off this ladder: the stage bar
 * does not offer it, and a lead in it is refused here like a terminal one. It
 * has its own ways in and out: `nurtureLead`, `returnFromNurture` when a new
 * discovery is booked, and `disqualifyLead`.
 */
export const LEAD_WORKING_STAGES = [
  STAGE_KEY.start,
  STAGE_KEY.attempted,
  STAGE_KEY.reached,
  STAGE_KEY.meeting_booked,
  STAGE_KEY.meeting_held,
] as const;
/**
 * A working stage's key: the shipped ones above, or a stage an admin added
 * (migration 0146), so a string the lead stage list holds.
 */
export type LeadWorkingStage = string;

/**
 * True while the lead is still being worked (not converted, disqualified or
 * parked). Every other stage is a working one, an admin's own among them.
 */
export function isWorkingStage(s: Lead["status"]): s is LeadWorkingStage {
  return !OFF_LADDER_KEYS.includes(s);
}

/**
 * Structured disqualify reasons — a short fixed list so "why we lose leads"
 * becomes a report (the free-text note stays as extra detail). Text-backed (no
 * DB enum) so the list stays cheap to extend.
 */
export const DISQUALIFY_REASONS = [
  "spam",
  "not_a_fit",
  "no_budget",
  "wrong_timing",
  "duplicate",
  "other",
  // Bastian's PRD, section 4: the ways a lead drops out after a discovery is booked.
  "no_show_twice",
  "no_decision_access",
  "no_urgency",
  "no_response",
] as const;
// Bastian's New Lead field option lists live in a client-safe module so forms can
// import them too; re-exported here for existing server-side importers.
export { COMPANY_SIZES, LEAD_SOURCES } from "./constants";
export type { CompanySize, LeadSource } from "./constants";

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
  // Stored in text columns, so the type is the column's shape: plain string.
  // The lead source is checked against the workspace's list once one is saved
  // (`resolveLeadSource`); the company size is still whatever the source said
  // ("SME (20–49)"), the manual form alone closing it on its dropdown.
  leadSource?: string | null;
  vertical?: string | null;
  companySize?: string | null;
  location?: string | null;
  /** Raise the contact's hard Do-Not-Call flag (set-only via createOrMergeContact). */
  doNotCall?: boolean;
  /** The company's own site, when the intake collected one (companies.website). */
  companyWebsite?: string | null;
  /**
   * The partner this enquiry is credited to, on a lead that is BORN credited
   * (Phase 3). Until now `leads.partner_id` had exactly one writer —
   * `setPartnerAttribution`, a member pressing a button on a record that already
   * existed — and this is the second.
   *
   * It runs the identical guard (`assertPartnerCanBeCredited`), so the two paths
   * cannot diverge into one being more permissive than the other. A refusal does
   * NOT drop the lead: dropping it would punish the referred company for
   * something the referrer did, and hide a signal worth seeing. The lead lands
   * unattributed and flagged, with the reason on `sourceDetail`.
   */
  partnerId?: string | null;
  /** Who submitted it, for the audit row. Never a `users` row. */
  actorPartnerUserId?: string | null;
  /**
   * The submission claimed a partner and the claim did not verify. The lead is
   * still created — dropping it punishes the referred company for something the
   * referrer did, and hides a signal worth seeing — but it lands unattributed
   * and flagged, with the reason recorded. The honest cause is a partner who
   * left the tab open over lunch; the other cause is somebody probing.
   */
  partnerTokenRefusal?: string | null;
  /** Fill the contact's notes (fill-blanks) — e.g. a scraped LinkedIn About. */
  notes?: string | null;
  message?: string | null;
  /** A key of the language list (PLAT-15); the webhook keeps only a listed one. */
  preferredLanguage?: string;
  receivedAt?: Date;
  /**
   * Ids the sender's own app minted for this submission (`pampasResponseId`), written into the payload of the
   * timeline line the submission leaves (the lead captured, or the note on the lead it folded into), so a
   * suite app's link can find the record by its own id (`modules/source-records`).
   */
  sourcePayload?: Record<string, unknown>;
  /** false for backfill imports (historical leads must not flood today's SLA queue). */
  createSlaTask?: boolean;
  /** Opt-in: run retroactive call relink + Gmail backfill for this person. Set by
   * interactive single-adds (manual form, extension capture); off for bulk imports. */
  attributeHistory?: boolean;
  actorUserId?: string | null;
  /**
   * Owner to assign the new lead to. Set for reps creating leads by hand or by CSV
   * import (→ the acting rep owns what they add); left null for the website webhook
   * so inbound leads stay in the shared inbox. Only applies to a NEWLY created lead
   * — a repeat inbound that folds into an existing open lead never changes owner.
   */
  ownerId?: string | null;
  /**
   * Skip the "repeat inbound folds onto an existing open lead" behaviour and
   * ALWAYS create a fresh lead. The webhook wants the fold (a duplicate form
   * submission shouldn't spawn a second lead); a CSV import does NOT — a re-import
   * should create a new, importer-owned lead that supersedes the stale one, rather
   * than silently folding into (and being unable to correct) the old record.
   */
  skipFold?: boolean;
  /**
   * An outbound reveal of somebody who already has a lead here, at any stage:
   * keep their latest lead and open no second one. Unlike the fold it writes
   * nothing onto that lead, because a reveal is not a new enquiry. An agent
   * runs a prospecting search on a schedule and is handed the same people
   * again, and with `skipFold` each run opened another lead for the same
   * person (one person, six leads in six nights). A person
   * somebody disqualified is not reopened either; reopening is a person's call.
   */
  keepExistingLead?: boolean;
  /**
   * Duplicate handling for the underlying contact. "reject" (imports + manual
   * create) refuses a duplicate person; "merge" (default, the website webhook)
   * folds as before. `allowDuplicate` is the "create anyway" override.
   */
  onDuplicate?: "merge" | "reject";
  allowDuplicate?: boolean;
  /**
   * A person already in the CRM, and their company, to open the lead on as
   * they are (an accepted acquisition prospect, PART-16): no contact is made
   * or merged, so the contact fields above are only the lead's words.
   */
  existingContact?: { contactId: string; companyId: string | null };
}

/**
 * Inbound lead → contact (merge) + a lead row in the `new` bucket + a
 * first-response SLA task on the contact, and push to the team. A repeat
 * message from a contact that still has an open (un-qualified) lead becomes a
 * note on that lead instead of a duplicate. Never creates a deal — that is what
 * Qualify does.
 */
/**
 * The partner-portal account that submitted this, if it still exists and still
 * belongs to the partner being credited. Null otherwise — the audit row is worth
 * having with a missing byline and is not worth losing a lead over.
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
 * The one lead a new fact about this contact belongs to: their most recently
 * created lead that is still being worked, or none.
 *
 * This rule was written inline inside `createInboundLead` for the repeat-enquiry
 * fold. It is now called from two places — the fold, and the calendar-driven
 * stage moves — and two sources picking DIFFERENT leads for the same person is a
 * bug that shows up months later as two half-worked leads. So the rule exists
 * once, here, and both callers ask it rather than re-deriving it.
 *
 * A lead in Nurture is still open (Bastian's PRD, section 4): a new
 * enquiry from that person folds onto it, a discovery booked for them brings
 * it back, and a move from evidence finds it and leaves it where it is
 * (`autoAdvanceVerdict` reads it as off the ladder).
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

  // Two enquiries for one contact with no open lead each look for one, find none and each make one. There is no lead
  // row yet to lock, and the contact row is locked the other way round by the lead mutators (lead, then contact), so
  // inbound writers take an advisory lock of their own: only they take it, and a holder waits on row locks, never the
  // reverse. The second then finds the first one's lead and folds onto it.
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

  // Repeat inbound while the lead is still being worked → note on that lead,
  // no duplicate. Folds across any working stage, and onto a lead in Nurture,
  // which stays there until a person moves it. Skipped for CSV imports
  // (skipFold) — a re-import must create a fresh, importer-owned lead, not fold
  // into a stale one it then can't correct.
  const openLead = input.skipFold ? undefined : await openWorkingLead(tx, contactId);
  // This instance's word for the timeline line, the task and the pop-ups below,
  // put into each template before a name goes in — never into the name.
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
    // A partner referring somebody we are ALREADY working folds onto that lead,
    // exactly as a repeat website enquiry does — and is never auto-credited.
    // Attribution on a record that already existed is a commercial decision with
    // money attached: sometimes they genuinely introduced it, sometimes they are
    // reaching for a commission on a deal we sourced, most often they simply did
    // not know. So the existing `partner_id` is left alone and a human is asked.
    if (input.partnerId && openLead.partnerId !== input.partnerId) {
      await tx
        .update(leads)
        .set({ partnerAttributionConflict: true })
        .where(eq(leads.id, openLead.id));
      await writeAudit(tx, {
        actorUserId: input.actorUserId ?? null,
        // Resolved, not trusted — see `resolvePartnerUser`. Here the claimed
        // partner is the one to check against: it is their account making the
        // claim, whoever ends up keeping the credit.
        actorPartnerUserId: await resolvePartnerUser(tx, input.actorPartnerUserId, input.partnerId ?? null),
        action: "lead.partner_conflict",
        entityType: "lead",
        entityId: openLead.id,
        before: { partnerId: openLead.partnerId },
        after: { claimedByPartnerId: input.partnerId, reason: "submission_on_existing_lead" },
      });
    }
    // The pop-up's words are the catalogue's (INT-12, the configuration plan's Day 6).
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

  // The credit, behind the same guard the picker runs. A refusal — an inactive
  // partner, a delivery partner, a partner referring their own company — leaves
  // the lead unattributed and flagged rather than throwing the referral away.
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
    // The refusal reason rides here so the row itself says why it is not
    // credited — a lead that is simply blank looks like nobody tried.
    sourceDetail: attributionRefusal
      ? `${input.sourceDetail ?? "partner-referral"} (unattributed: ${attributionRefusal})`.slice(0, 200)
      : input.sourceDetail ?? null,
    // `||`: whitespace comes back from the guard as "", which means none.
    leadSource: leadSource || null,
    vertical: input.vertical ?? null,
    companySize: input.companySize ?? null,
    // `location` has been on `InboundLeadInput` and on the `leads` table since
    // the go-live spec, and was never in this insert — so every inbound lead's
    // region was accepted by the type, carried through the contact write, and
    // dropped on the lead itself.
    location: input.location ?? null,
    message: input.message ?? null,
    partnerId,
    partnerAttributionConflict: Boolean(attributionRefusal),
    ownerId: input.ownerId ?? null,
  });

  // The suite event feed: one place, the only insert into `leads`, same transaction.
  await emitSuiteEvent(tx, { type: "fennec.lead.created", subject: { leadId }, data: { source } });

  if (input.partnerId || input.partnerTokenRefusal) {
    await writeAudit(tx, {
      actorUserId: input.actorUserId ?? null,
      // Resolved rather than trusted, and for a blunt reason:
      // `audit_events.actor_partner_user_id` is a foreign key, so an id that no
      // longer names a row raises 23503 and rolls back the ENTIRE transaction —
      // taking the referral with it. A token minted fifteen minutes ago against
      // an account since revoked would lose the lead rather than the byline.
      // It also stops the audit naming a person who has moved to another partner.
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

  // Routing (PROC-10): the team's `lead_created` rules, run by the worker. A
  // folded repeat enquiry returned above, so a lead is routed once.
  await enqueueJob(tx, "automation.evaluate", {
    trigger: "lead_created",
    leadId,
    contactId,
    ownerId: input.ownerId ?? null,
    brandId: input.brandId,
    source,
  });

  // Which channels get the reply task is the team's (`reply_task_sources`, Corwin).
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
 * Qualify a lead into a deal. Mirrors acquisition's convertProspect: locks the
 * lead, is idempotent (returns the existing deal if already qualified), then
 * calls createDeal (the one sanctioned deal-creation path — it owns stage
 * defaulting, activity, analytics and automations). The contact always comes
 * from the lead; the caller supplies pipeline/stage/owner/value/title, and an
 * optional companyName ("select or create" the Company on convert): when set it
 * is resolved via findOrCreateCompany and becomes the Opportunity's company AND
 * links the lead's contact to it. Omitted → the lead's current company stands.
 */
export async function qualifyLead(
  tx: DbOrTx,
  input: {
    leadId: string;
    /** The new opportunity's terms; not read when joining `dealId`. */
    deal?: DealInput;
    companyName?: string | null;
    actorUserId: string;
    /** Join this open opportunity (at the lead's company or person) instead of creating one. */
    dealId?: string | null;
    /** Create one even though the company already has an open opportunity. */
    newOpportunity?: boolean;
    /** Other open leads at the company to put on the same opportunity (the people of the same meeting). */
    bringLeadIds?: string[];
    /**
     * A person chose to open the opportunity themselves (New opportunity, or
     * `create_deal`): the lead goes with it from any open stage, as attaching a
     * lead to an opportunity already does (`addDealContact`).
     */
    direct?: boolean;
  },
  now = new Date(),
): Promise<string> {
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const lead = (await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1))[0];
  if (!lead) throw await leadRefusal(tx, "Lead not found");
  if (lead.status === STAGE_KEY.converted && lead.qualifiedDealId) return lead.qualifiedDealId;
  // The stages a lead converts from are the instance's (PROC-02; "Can convert
  // from here" on a stage's menu, migration 0145).
  const stages = await leadStages(tx);
  if (!input.direct && !stages.find((s) => s.key === lead.status)?.converts) {
    // The stages by this instance's names for them, as the stepper above the
    // convert form shows them. Only our words take its word for a lead; a
    // stage's name is the operator's own (`advanceLeadStatus`'s title).
    const settings = await getSettings(tx);
    const { leadStageLabels } = settings;
    const from = stages.filter((s) => s.converts).map((s) => stageLabel(leadStageLabels, s.key));
    const named = from.length > 1 ? `${from.slice(0, -1).join(", ")} or ${from[from.length - 1]}` : (from[0] ?? "");
    throw new LeadError(
      `${renameRecords("A lead converts to a deal only from the", settings)} ${named} stage (this one is at ${stageLabel(leadStageLabels, lead.status)}).`,
    );
  }

  // One opportunity per company unless somebody says otherwise (Bastian:
  // three people from one meeting became three Qualified opportunities). Joining
  // is `addDealContact`, the "Add person" path: converted onto that deal, history
  // and partner credit as it does them, and the pipeline still counts one.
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

  // "Select or create the Company": a typed/picked name resolves (dedup by
  // normalized name) and links this lead's contact to it too. No name → keep the
  // lead's existing company. Only this lead's contact is touched, never siblings.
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
    // `qualifyLead` is the other writer of `contacts.company_id` that does not
    // already maintain the pair, and it leaves the same stale site memberships
    // behind as an ordinary Company edit does. (`mergeCompanies` writes the
    // column too and is fine: it repoints sites by hand, precisely because
    // `sites` is UNIQUE (company_id, name) and cannot ride its blind loop.)
    if (previousCompanyId && previousCompanyId !== companyId) {
      await pruneSiteContacts(tx, {
        contactId: lead.contactId,
        fromCompanyId: previousCompanyId,
        actorUserId: input.actorUserId,
      });
    }
  }

  // The milestone log counts the conversion for the opportunity's company, so
  // when the form chose or corrected it, the lead's rows (outreach, booking,
  // sat) move there first: one company's funnel, never split in two.
  if (companyId) await moveLeadRows(tx, lead.id, companyId);

  // Referral inheritance (PRD §7): the deal takes the lead's partner, else the
  // contact's, else the company's. Never overwrites — a new deal has no partner
  // yet. Disagreeing sources still take the lead's, but flag the deal below.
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
      // The lead's owner, unless the conversion named one. The seeded pipeline's
      // first stage is the Pulse handoff trigger and, where Pulse is configured,
      // `createDeal` refuses to open a deal there without an owner — so a conversion that did not pick one
      // failed with "Assign an owner before creating an opportunity in the Pulse
      // handoff stage", on a lead that already had an owner sitting right there.
      // Inheriting it here rather than defaulting the form's select is what also
      // covers the MCP `qualify_lead` tool, where `ownerId` is optional and no
      // form prop can reach. Same inheritance the comm-log already does with
      // `lead.ownerId ?? user.id`.
      ownerId: input.deal.ownerId ?? lead.ownerId ?? input.actorUserId,
    },
    {
      actorUserId: input.actorUserId,
      source: `lead_qualified:${lead.id}`,
      partnerId: inheritedPartnerId,
    },
  );

  // Its own fields go with it (Corwin): the deal and the contact take the
  // lead's custom values where they have a matching field (`carriedValues`).
  await carryLeadCustomValues(tx, { leadId: lead.id, dealId, contactId: lead.contactId, actorUserId: input.actorUserId });

  // R2: the deal inherits the history that produced it. Activity logged against
  // this contact during THIS lead's lifetime is still deal-less (dealId null);
  // attach it to the deal this conversion creates, so deal-scoped reads —
  // timeline, riskiest_deals, the prediction inputs — see the real work (the
  // discovery meeting and its transcript, notes, completed tasks) instead of
  // "zero meetings". Bastian's proposed rule: pre-conversion activity → the deal
  // that conversion created; multi-deal falls out because prior-era activity
  // already carries a deal_id.
  //
  // Scope is deliberately bounded — a contact is deduped to one record and can
  // span other workflows, so the sweep is NOT "every deal-less row for this
  // contact":
  //   • occurred_at >= lead.createdAt — only this lead's own era, never a prior
  //     relationship's history or a sibling deal's later activity;
  //   • exclude partnership-workflow rows (payload carries partnerLeadId) — a
  //     "Partnership lead converted" system row must never land on a sales deal.
  // (createDeal's own "Deal created" row and the "Lead converted" row below are
  // written with dealId set, so they're untouched.)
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

  // Conflict is surfaced, never resolved silently: flag the deal and audit the
  // disagreeing sources alongside the partner that won.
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

  // The milestone log: the company became an opportunity (its rows moved
  // above; with no company named, those still keyed on the lead's own id move
  // to its person's). Never a sat row (rule 4): that comes only from a
  // meeting. Converted straight into Negotiation / Decision or lost, the deal
  // proves that step too.
  if (!companyId) await rekeyLeads(tx, { leadId: lead.id });
  const converted = { happenedAt: now, proof: "stage_move", proofRef: auditId, leadId: lead.id, dealId } as const;
  await record(tx, { ...converted, step: "opportunity" });
  await recordOpeningStage(tx, converted);

  await bringAlong(tx, dealId, input.bringLeadIds, lead.id, input.actorUserId);
  return dealId;
}

/** Why `dealId` cannot be joined: missing, closed, or at another company. */
async function notJoinable(tx: DbOrTx, dealId: string): Promise<LeadError> {
  const [deal] = await tx.select({ status: deals.status }).from(deals).where(eq(deals.id, dealId)).limit(1);
  if (!deal) return new LeadError(`No opportunity ${dealId}: take the id from list_deals.`);
  if (deal.status !== "open") return new LeadError(`That opportunity is ${deal.status}; only an open one can be joined.`);
  return leadRefusal(tx, "That opportunity is not at this lead's company or person.");
}

/**
 * The other people of the meeting onto the same opportunity, each through
 * `addDealContact`. Only open leads at the opportunity's company: anyone else
 * (converted meanwhile, disqualified, another company) is refused, so nothing
 * lands on the deal unseen.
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
 * What a move's evidence says, for the milestone log: when it really happened
 * (a booking's agreed time, a recording's start, a call or a message; the
 * move's own time when left out), the meeting that proves a sat discovery, and
 * the call, email or logged message that proves an outreach step. Only a move
 * that names a meeting writes Discovery sat (rule 4). Without a proof the move
 * itself is the proof (its audit row).
 */
export interface LeadMoveEvidence {
  at?: Date | null;
  meetingRef?: string | null;
  proof?: { kind: "call" | "email" | "manual"; ref: string } | null;
  /** The rung the evidence proves when the lead lands on another, that rung being archived: the milestone row is its. */
  rung?: string;
}

/** Advance a lead between working stages (new ↔ outreach_attempted ↔ contacted ↔
 * discovery_booked ↔ discovery_completed), the detail stepper. Converted,
 * disqualified and nurture leads are off the ladder and refused. */
export async function advanceLeadStatus(
  tx: DbOrTx,
  input: {
    leadId: string;
    to: LeadWorkingStage;
    /** Null when the move had no human behind it — see `because`. `writeAudit`
     * and `recordActivity` have always taken a null actor; only this signature
     * did not, and a background writer has nobody to name. */
    actorUserId: string | null;
    /**
     * Set by an automatic move, never by the stepper. It replaces the bare
     * "Lead stage: a → b" line with a sentence a rep can read six weeks later,
     * and records what caused the move on BOTH the activity and the audit row —
     * so every row this feature ever wrote can be listed back by
     * `after->>'source'` alone.
     */
    because?: { title: string; source: string; payload?: Record<string, unknown> };
    /**
     * A person's answer to "Was the earlier move a mistake?", asked on a move
     * back. Left out, it is recorded as null: nobody answered.
     */
    earlierMoveWasMistake?: boolean | null;
    /** What the move's evidence says, for the milestone log (`LeadMoveEvidence`). */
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
  // A move back by hand carries the person's answer and the forward moves it
  // undoes onto its audit row, read before that row is written. An automatic
  // move (`because`) only ever goes forward, and asks nobody. Forward and back
  // are the lead stage list's order, so moving a stage on the strip
  // moves it on the ladder; the ended and parked stages are never on it.
  const ladder = ladderOf(await leadStages(tx));
  const rank = (stage: string) => ladder.indexOf(stage);
  // A stage is moved to only while it is on the ladder: on the list, not archived, not ended or parked.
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
      // Stamp the discovery-sat moment once, on FIRST entry only. Working stages
      // are bidirectional, so a lead that bounces back to discovery_booked and
      // forward again must not re-stamp — the already-loaded row is the guard.
      // A move that knows when the meeting was (a recording, a meeting marked
      // Sat) stamps that, not the click (PRD, section 8 item 8).
      ...(input.to === STAGE_KEY.meeting_held && !lead.discoveryCompletedAt
        ? { discoveryCompletedAt: input.evidence?.at ?? now }
        : {}),
    })
    .where(eq(leads.id, lead.id));
  const cause = input.because
    ? { source: input.because.source, ...(input.because.payload ?? {}) }
    : {};
  // A person's move into Discovery sat names the meeting it stands on (the
  // box's Sat, or the day they gave), so a Yes back takes that Sat back with
  // the move (`takeBackSats`). Arctic's move names its recording, which stands.
  const satMeeting =
    !input.because && input.to === STAGE_KEY.meeting_held && rank(input.to) > rank(before)
      ? (input.evidence?.meetingRef ?? null)
      : null;
  // A move by hand names both stages the way the lead page does: this
  // instance's label, else the stage in words. The slugs ("contacted →
  // discovery_booked") were printed as they were stored. Only the prefix takes
  // the instance's word for a lead; a stage label is the operator's own.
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
    // `cause` first: the status is this row's whole point, and a payload key
    // that happened to be called `status` must not be able to overwrite it in
    // the one table the reports trust and no migration can reach.
    after: { ...cause, ...answer, ...(satMeeting ? { meetingId: satMeeting } : {}), status: input.to },
  });

  // The milestone log. A move back answered "it was a mistake" voids what the
  // moves it undoes proved, and what earlier moves back above its stage proved;
  // any move back then proves the stage it lands on if nothing there counts
  // (`recordMoveBack`). A forward move proves the step it lands on. A click
  // into Discovery sat proves nothing on its own (rule 4): only a move
  // carrying its meeting writes that step. An automatic outreach move proved
  // its step with the call or message instead (`evidence.proof`), so a Yes
  // takes that row back on its own path (`voidOutreachMove`).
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
    // A meeting proves a booking as well as a sat discovery: the Meetings box
    // names the meeting it booked, whose own row this then is.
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

/** Why a meeting's Sat stopped counting when the move into Discovery sat was a mistake. */
const MOVE_WAS_MISTAKE = "The earlier move was a mistake.";

/**
 * A Yes back takes back what the moves into Discovery sat it undoes stood on
 * (PRD section 8 item 7: a run of mistaken clicks). The Sat of the meeting a
 * person's move named stops counting with the move, and with it the sat row
 * and the booking that row filled in. A meeting written only to carry that Sat
 * (the day given on the stage bar or over MCP: no invite, no recording, no
 * booking of its own) is removed, as one added by mistake is; any other gets
 * back the outcome it had before Sat. A meeting Arctic recorded keeps its Sat,
 * since the recording proves it happened. The sat stamp the Meetings Sat
 * report reads becomes the earliest sat still counted, or none.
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
    // What the meeting had before it was marked Sat, from that save's audit row.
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

/** Assign (or unassign, ownerId=null) a lead to a rep. Idempotent; records the
 * change so the lead's timeline shows who picked it up. A routing rule assigns
 * with no actor (PROC-10). */
export async function assignLead(
  tx: DbOrTx,
  input: { leadId: string; ownerId: string | null; actorUserId: string | null },
  now = new Date(),
): Promise<void> {
  // Locked before it is read, like the other lead mutators: a second assignment (a person, or a routing rule) waits,
  // then compares against the owner the first one set instead of the one it saw before.
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const lead = (await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1))[0];
  if (!lead) throw await leadRefusal(tx, "Lead not found");
  if ((lead.ownerId ?? null) === (input.ownerId ?? null)) return;

  await tx
    .update(leads)
    .set({ ownerId: input.ownerId, updatedAt: now })
    .where(eq(leads.id, lead.id));

  // The reply task goes where the lead goes: an open first-response task still
  // with the lead's previous owner (nobody, for a lead from the shared inbox)
  // moves to the new one. A task somebody else took stays theirs.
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

/** Patch lead-record fields the rep edits inline on the detail page: its own
 * `location`, plus the lead-qualification fields shown on the lead (Lead Source /
 * Vertical / Company Size). These live on the lead — not the contact — because the
 * detail page, CSV export, MCP `get_lead` and the list all read the lead's copy, so
 * an edit that only touched the contact never showed up. Only keys present in the
 * patch are written; "" clears to null. A lead source goes through
 * `resolveLeadSource`, which keeps the one the lead already has. Attributed + audited. */
export async function updateLead(
  tx: DbOrTx,
  id: string,
  patch: {
    location?: string | null;
    leadSource?: string | null;
    vertical?: string | null;
    companySize?: string | null;
    /** Already resolved to an id by the caller — `null` detaches the company. */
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

/** Disqualify a working lead or one in Nurture (idempotent; a converted lead
 * can't be). Takes an optional structured reason code plus a free-text note,
 * and keeps the stage the lead had reached ("dropped out after discovery
 * booked"), worked out from the milestone log and never typed. From Nurture,
 * its open "Come back to this lead" tasks are done, named on the audit row. */
export async function disqualifyLead(
  tx: DbOrTx,
  input: {
    leadId: string;
    reason?: string | null;
    /** A disqualify reason key the instance offers (option_list_items, Anselm). */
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

/** The stages a reopened lead can go back to: the reach steps, before anything was booked. */
export const REOPEN_STAGES = [STAGE_KEY.start, STAGE_KEY.attempted, STAGE_KEY.reached] as const satisfies readonly LeadWorkingStage[];
export type ReopenStage = (typeof REOPEN_STAGES)[number];

/**
 * Why a disqualified lead may not be reopened, or null when it may (PROC-11, the
 * configuration plan's Day 6): only a lead disqualified with a reason whose role
 * is `reopens` (a loss about reaching the person, not a decision about the
 * company), set with "Can reopen" in "Edit list..." beside the disqualify reason
 * picker or `set_picklist_option`. It read English patterns in the free text
 * until then. A lead with no reason code reads as `other`.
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
 * Reopen a lead that was disqualified for contact data or reach, once a way to
 * the person (or another person) is found: a wrong number is not a verdict on
 * the company. The disqualification stays on the record (the activity and
 * audit row carry its date, code and reason, and the stage history shows both
 * moves); the lead's own columns are cleared, because the funnel reads
 * `disqualified_at` beside the status. Audited as a stage change.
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

/**
 * A deliberate refusal written for a person, as opposed to a bug — the same
 * doctrine as `SiteError`. A form shows it, and every lead tool hands it to the
 * agent verbatim (`delete_lead` as its `{ ok: false }` answer, the others as
 * "<tool> refused: …"); any other error is scrubbed. Earlier only
 * `deleteLead` threw it, so qualify, advance, assign, update and disqualify
 * answered an agent "Tool qualify_lead failed." with nothing to act on.
 */
export class LeadError extends Error {}

/**
 * A `LeadError` in this instance's word for a lead, read only when refusing.
 * `text` is ours — a status slug at most, never anything a person typed — so it
 * is renamed whole.
 */
export async function leadRefusal(tx: DbOrTx, text: string): Promise<LeadError> {
  return new LeadError(renameLead(text, (await getSettings(tx)).leadNoun));
}

/**
 * Delete a lead — for cleaning up a bad capture or a test record, which nothing
 * else in the CRM could do (disqualify only marks it dead, and it stays in the list).
 *
 * Deliberately conservative:
 * - A **converted** lead is refused. It produced a real Opportunity, and deleting it
 *   would erase where that deal came from — disqualify/close the deal instead.
 * - The contact is removed too, but ONLY when this lead was the only thing holding
 *   it: no other leads, no deals, no partner records. So a bad capture disappears
 *   completely, while a person who matters to anything else is always kept.
 * - Calls are never destroyed: `calls.contact_id` is ON DELETE SET NULL, so dial
 *   history and the Call Activity counts survive the contact going away.
 *
 * Audited either way (`lead.deleted`, plus `contact.deleted` when it cascades).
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

  // Its milestone rows outlive it with the link emptied (rule 2), which is also
  // what marked a test lead's rows as test: void those while the link is there.
  if (lead.isTest) {
    await voidTestLead(tx, { leadId: lead.id, by: input.actorUserId });
    // Its discovery meetings would lose that link the same way, and count as real.
    await tx.delete(discoveryMeetings).where(eq(discoveryMeetings.leadId, lead.id));
  }
  await tx.delete(leads).where(eq(leads.id, lead.id));
  // Fields linking to it are cleared (Corwin).
  await relinkRelations(tx, "lead", [lead.id], null, input.actorUserId);

  // Is the contact now holding nothing? Count what would keep them alive.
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
    // Cascades activities/tasks/messages; calls keep their rows (SET NULL).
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
// Nurture lives in nurture.ts; re-exported so imports stay as they were.
export { nurtureLead, returnFromNurture, undoReturnFromNurture } from "./nurture";

/**
 * Open an opportunity for a person, the way New opportunity and `create_deal`
 * do. A person with an open lead converts it onto the new opportunity, history,
 * custom values and partner credit included, so they are never counted as a
 * lead and a contact at once. Anyone else gets the plain opportunity.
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
