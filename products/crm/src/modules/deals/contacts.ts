import {
  and,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql as dsql,
} from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { newId } from "@/common/ids";
import {
  activities,
  auditEvents,
  companies,
  contacts,
  dealContacts,
  dealPapers,
  deals,
  discoveryMeetings,
  leads,
  pipelineStages,
  users,
} from "@/db/schema";
import type { PaperKind } from "@/db/schema/paper";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { referralPartnerForLead } from "@/modules/partners/attribution";
import { renameLead } from "@/modules/leads/noun";
import { meetingKey } from "@/modules/meetings/rules";
import { getSettings } from "@/modules/settings/registry";
import { record, rekeyLeads, voidMove } from "@/modules/milestones/service";
import { carryLeadCustomValues } from "@/modules/custom-fields/service";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { contactNameLike } from "@/modules/search/name";

/**
 * More than one person on an opportunity.
 *
 * Bastian: "Kofi and Tomas sat with us, I converted Kofi into an
 * opportunity and want to do the same with Tomas but don't want my stats saying
 * there's two opportunities or Pulse potentially creating a duplicate opportunity
 * for the same company."
 *
 * So attaching a lead here does what converting it would have done — the lead
 * ends up `converted` and pointed at this deal, and its history moves onto this
 * deal — except that no second deal is created. One opportunity, both people, one
 * row in the pipeline.
 */

interface DealContactRow {
  contactId: string;
  firstName: string | null;
  lastName: string | null;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  /** The lead they arrived on, if any — so the card can link back to it. */
  leadId: string | null;
  addedByName: string | null;
  createdAt: Date;
}

/** The extra people on a deal, oldest first. Never includes the primary contact. */
export async function listDealContacts(db: DbOrTx, dealId: string): Promise<DealContactRow[]> {
  return db
    .select({
      contactId: dealContacts.contactId,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      jobTitle: contacts.jobTitle,
      email: contacts.email,
      phone: contacts.phone,
      leadId: dealContacts.leadId,
      addedByName: users.name,
      createdAt: dealContacts.createdAt,
    })
    .from(dealContacts)
    .innerJoin(contacts, eq(contacts.id, dealContacts.contactId))
    .leftJoin(users, eq(users.id, dealContacts.addedBy))
    .where(eq(dealContacts.dealId, dealId))
    .orderBy(dealContacts.createdAt);
}

/**
 * The open opportunity a person's calls, meetings and signed documents belong on.
 *
 * Attaching someone moves the history they already had onto the deal. Everything
 * they do afterwards has to land there too, or the feature only fixes the past:
 * Tomas's next call went on his contact timeline while Kofi's went on the
 * opportunity, because live attribution keyed on `deals.contact_id` alone.
 *
 * Being the deal's primary contact outranks being attached to it — someone filed
 * under their own opportunity keeps it even while they sit on a second one as an
 * extra name. Oldest open deal breaks the rest, which is the tie-break each call
 * site used before they shared this one.
 */
export async function openDealForContact(
  db: DbOrTx,
  contactId: string,
): Promise<{ id: string; ownerId: string | null } | undefined> {
  const attached = db
    .select({ dealId: dealContacts.dealId })
    .from(dealContacts)
    .where(eq(dealContacts.contactId, contactId));
  const isPrimary = dsql<boolean>`${deals.contactId} = ${contactId}`;

  const [row] = await db
    .select({ id: deals.id, ownerId: deals.ownerId })
    .from(deals)
    .where(
      and(eq(deals.status, "open"), or(eq(deals.contactId, contactId), inArray(deals.id, attached))),
    )
    .orderBy(desc(isPrimary), deals.createdAt)
    .limit(1);
  return row;
}

/**
 * Every deal a signed SOW from these people could be for — as its primary
 * contact or attached — oldest first: the open ones, and the won ones that
 * never had an SOW stamped (won by hand before the signature was heard of).
 * Where `openDealForContact` picks one, this is for the case that must refuse
 * to pick: a signed SOW whose signers span two opportunities (play 18). Leaving
 * the won-by-hand deal out would make its own SOW look like the only candidate
 * for the signer's NEXT deal, and stamp that one instead.
 */
export async function sowCandidateDeals(
  db: DbOrTx,
  contactIds: string[],
): Promise<Array<{ id: string; title: string; ownerId: string | null }>> {
  if (contactIds.length === 0) return [];
  const attached = db
    .select({ dealId: dealContacts.dealId })
    .from(dealContacts)
    .where(inArray(dealContacts.contactId, contactIds));
  return db
    .select({ id: deals.id, title: deals.title, ownerId: deals.ownerId })
    .from(deals)
    .where(
      and(
        or(eq(deals.status, "open"), and(eq(deals.status, "won"), isNull(deals.sowSignedAt))),
        or(inArray(deals.contactId, contactIds), inArray(deals.id, attached)),
      ),
    )
    .orderBy(deals.createdAt);
}

export class DealContactError extends Error {}

/**
 * Attach a person to an opportunity — by lead, or by contact directly.
 *
 * Exactly one of `leadId` / `contactId`. A lead brings four side effects, all of
 * them the ones converting it would have had:
 *
 * 1. it becomes `converted` and points at THIS deal, so it leaves the open-leads
 *    queue and the funnel counts it once;
 * 2. its previous status is kept on the join row, so detaching can put it back
 *    exactly rather than guessing at a stage;
 * 3. the activity logged during that lead's life moves onto this deal, bounded
 *    the same way `qualifyLead` bounds it — this lead's era only, and never a
 *    partnership-workflow row;
 * 4. the partner who introduced it is credited on the deal — unless the deal
 *    already credits someone else, which is flagged for a human rather than
 *    resolved either way.
 *
 * Idempotent: attaching someone already on the deal changes nothing and reports
 * it, rather than erroring or writing a second row.
 */
export async function addDealContact(
  tx: DbOrTx,
  input: { dealId: string; leadId?: string; contactId?: string; actorUserId: string },
): Promise<{ added: boolean; contactId: string }> {
  if (Boolean(input.leadId) === Boolean(input.contactId)) {
    throw new DealContactError("Name exactly one of leadId or contactId.");
  }

  const [deal] = await tx
    .select({ id: deals.id, contactId: deals.contactId, partnerId: deals.partnerId })
    .from(deals)
    .where(eq(deals.id, input.dealId))
    .limit(1);
  if (!deal) throw new DealContactError("Opportunity not found.");

  // Take the row lock before reading the status, the way `qualifyLead` and
  // `advanceLeadStatus` do. Without it two concurrent attaches — or an attach
  // racing a real conversion — both read "not converted", and the second write
  // silently overwrites the first lead→deal pointer.
  const lockLead = async (id: string) => {
    await tx.execute(dsql`SELECT id FROM ${leads} WHERE id = ${id} FOR UPDATE`);
    const [row] = await tx
      .select({
        id: leads.id,
        contactId: leads.contactId,
        companyId: leads.companyId,
        partnerId: leads.partnerId,
        status: leads.status,
        createdAt: leads.createdAt,
      })
      .from(leads)
      .where(eq(leads.id, id))
      .limit(1);
    return row;
  };

  let lead: Awaited<ReturnType<typeof lockLead>>;
  if (input.leadId) {
    lead = await lockLead(input.leadId);
    if (!lead) throw new DealContactError(renameLead("Lead not found.", (await getSettings(tx)).leadNoun));
  } else {
    // A person with an open lead is offered by the picker twice — once as a lead
    // and once as a contact — and the two entries are indistinguishable to read.
    // Picking the contact one used to attach them WITHOUT touching the lead,
    // which left it sitting in the open queue for someone to convert later into
    // exactly the second opportunity this feature exists to prevent. So a bare
    // contact id resolves to their open lead when they have one, and the caller
    // gets the same outcome either way. That covers MCP too, where there is no
    // picker to fix.
    const [open] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(
        and(
          eq(leads.contactId, input.contactId!),
          notInArray(leads.status, [STAGE_KEY.converted, STAGE_KEY.disqualified]),
        ),
      )
      .orderBy(desc(leads.createdAt))
      .limit(1);
    if (open) lead = await lockLead(open.id);
  }

  // A disqualified lead is a decision someone made; attaching must not quietly
  // reverse it into "converted". `qualifyLead` gates on the same terminal states.
  if (lead && lead.status === STAGE_KEY.disqualified) {
    throw new DealContactError(
      renameLead("That lead was disqualified; requalify it first.", (await getSettings(tx)).leadNoun),
    );
  }

  const contactId = lead ? lead.contactId : input.contactId!;

  // The primary contact is already on the deal by definition. Saying so is
  // kinder than a unique-violation, and it is the likeliest mistake to make.
  if (contactId === deal.contactId) {
    throw new DealContactError("That person is already the opportunity's main contact.");
  }

  // Carried out of the conversion branch below so the attach's own audit row
  // names the partner this deal ends up crediting.
  let creditedPartnerId: string | null = deal.partnerId;
  // When this attach is what converts the lead: its opportunity row is written
  // below, once the attach's own audit row can be named as the proof.
  let convertedAt: Date | null = null;

  const inserted = await tx
    .insert(dealContacts)
    .values({
      id: newId("dc"),
      dealId: deal.id,
      contactId,
      leadId: lead?.id ?? null,
      // Nothing to restore if the lead was already converted before it got here.
      leadPrevStatus: lead && lead.status !== STAGE_KEY.converted ? lead.status : null,
      addedBy: input.actorUserId,
    })
    .onConflictDoNothing({ target: [dealContacts.dealId, dealContacts.contactId] })
    .returning({ id: dealContacts.id });

  if (inserted.length === 0) return { added: false, contactId };

  if (lead && lead.status !== STAGE_KEY.converted) {
    const now = new Date();
    convertedAt = now;
    await tx
      .update(leads)
      .set({
        status: STAGE_KEY.converted,
        qualifiedDealId: deal.id,
        qualifiedAt: now,
        decisionActorId: input.actorUserId,
        updatedAt: now,
      })
      .where(eq(leads.id, lead.id));

    // Converted here as by `qualifyLead`, so its custom values carry the same way (Corwin).
    await carryLeadCustomValues(tx, { leadId: lead.id, dealId: deal.id, contactId: lead.contactId, actorUserId: input.actorUserId });

    // The same bounded sweep `qualifyLead` runs: this lead's era only, and never
    // a partnership-workflow row. The moved ids are kept on the join row so
    // detaching can put back these rows and ONLY these — see removeDealContact.
    const swept = await tx
      .update(activities)
      .set({ dealId: deal.id })
      .where(
        and(
          eq(activities.contactId, lead.contactId),
          isNull(activities.dealId),
          gte(activities.occurredAt, lead.createdAt),
          dsql`(${activities.payload} IS NULL OR NOT (${activities.payload} ? 'partnerLeadId'))`,
        ),
      )
      .returning({ id: activities.id });

    if (swept.length > 0) {
      await tx
        .update(dealContacts)
        .set({ sweptActivityIds: swept.map((a) => a.id) })
        .where(eq(dealContacts.id, inserted[0]!.id));
    }

    // A lead that arrives with a partner arrives with a commission. Converting it
    // carries that onto the deal; attaching it has to do the same, or the
    // introduction lands on a deal crediting nobody while the partner's portal
    // still ticks "Qualified" off the ladder — a milestone reached with no money
    // behind it. Same resolution `qualifyLead` uses, kind gate included.
    //
    // The one case conversion never meets: this deal may already credit someone
    // else. Re-pointing it is not this operation's call — a confirmed percentage
    // and its payouts hang off that partner, which is why `setPartnerAttribution`
    // guards that edit — so the existing credit stands and the disagreement is
    // flagged and audited, the way disagreeing sources are on convert. The deal
    // page shows the flag and the portal stops calling the split agreed until a
    // human decides who introduced this opportunity.
    const referral = await referralPartnerForLead(tx, lead, lead.companyId);
    const credit = referral.partnerId !== null && deal.partnerId === null;
    const conflict =
      referral.conflict ||
      (referral.partnerId !== null &&
        deal.partnerId !== null &&
        deal.partnerId !== referral.partnerId);

    if (credit || conflict) {
      await tx
        .update(deals)
        .set({
          ...(credit ? { partnerId: referral.partnerId } : {}),
          ...(conflict ? { partnerAttributionConflict: true } : {}),
          updatedAt: new Date(),
        })
        .where(eq(deals.id, deal.id));
    }
    if (conflict) {
      await writeAudit(tx, {
        actorUserId: input.actorUserId,
        action: "deal.partner_conflict",
        entityType: "deal",
        entityId: deal.id,
        before: { ...referral.sources, dealPartnerId: deal.partnerId },
        after: { resolvedPartnerId: deal.partnerId ?? referral.partnerId },
      });
    }
    creditedPartnerId = deal.partnerId ?? referral.partnerId;
  }

  await recordActivity(tx, {
    kind: "system",
    subjectType: "deal",
    subjectId: deal.id,
    contactId,
    dealId: deal.id,
    actorUserId: input.actorUserId,
    title: lead
      ? renameLead("Lead added to this Opportunity", (await getSettings(tx)).leadNoun)
      : "Contact added to this Opportunity",
    payload: { dealId: deal.id, contactId, leadId: lead?.id ?? null },
  });
  const auditId = await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "deal.contact_added",
    entityType: "deal",
    entityId: deal.id,
    after: { contactId, leadId: lead?.id ?? null, partnerId: creditedPartnerId },
  });

  // The milestone log, as `qualifyLead` writes it: the lead's rows move to its
  // company, and the company became an opportunity with this deal.
  if (lead && convertedAt) {
    await rekeyLeads(tx, { leadId: lead.id });
    await record(tx, {
      step: "opportunity",
      proof: "stage_move",
      proofRef: auditId,
      leadId: lead.id,
      dealId: deal.id,
      happenedAt: convertedAt,
    });
  }

  return { added: true, contactId };
}

/**
 * Detach a person, and put their lead back where it was.
 *
 * The restore is exact rather than a guess: the join row kept the status the lead
 * had before attaching. A lead that was already converted when it was attached
 * stored no previous status and is left alone — attaching did not change it, so
 * detaching should not either.
 *
 * The primary contact cannot be detached; that is a different operation (change
 * the deal's contact) with different consequences.
 */
export async function removeDealContact(
  tx: DbOrTx,
  input: { dealId: string; contactId: string; actorUserId: string },
): Promise<{ removed: boolean }> {
  const [row] = await tx
    .select({
      id: dealContacts.id,
      leadId: dealContacts.leadId,
      leadPrevStatus: dealContacts.leadPrevStatus,
      sweptActivityIds: dealContacts.sweptActivityIds,
    })
    .from(dealContacts)
    .where(
      and(eq(dealContacts.dealId, input.dealId), eq(dealContacts.contactId, input.contactId)),
    )
    .limit(1);
  if (!row) return { removed: false };

  // Put the history back where it came from. By id, not by re-running the
  // sweep's predicate: a re-sweep would also claw back work logged against this
  // person on this deal AFTER the attach, and would strip the "Lead added to
  // this Opportunity" row the attach itself wrote. Without this, a mis-attach is
  // permanent — the rows keep pointing at the wrong deal, and a later proper
  // conversion finds nothing to move because they are no longer deal-less.
  const swept = row.sweptActivityIds ?? [];
  if (swept.length > 0) {
    await tx
      .update(activities)
      .set({ dealId: null })
      .where(and(inArray(activities.id, swept), eq(activities.dealId, input.dealId)));
  }

  await tx.delete(dealContacts).where(eq(dealContacts.id, row.id));

  if (row.leadId && row.leadPrevStatus) {
    const reverted = await tx
      .update(leads)
      .set({
        status: row.leadPrevStatus as typeof leads.$inferSelect.status,
        qualifiedDealId: null,
        qualifiedAt: null,
        updatedAt: new Date(),
      })
      // Only if it is still pointed at THIS deal — if someone has since converted
      // it properly, that is the newer truth and detaching must not undo it.
      .where(and(eq(leads.id, row.leadId), eq(leads.qualifiedDealId, input.dealId)))
      .returning({ id: leads.id });
    // The attach converted it, so its opportunity row goes with the conversion
    // it proved: the rows whose proof is an attach of this lead to this deal.
    if (reverted.length > 0) {
      const attaches = await tx
        .select({ id: auditEvents.id })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.action, "deal.contact_added"),
            eq(auditEvents.entityType, "deal"),
            eq(auditEvents.entityId, input.dealId),
            dsql`${auditEvents.after}->>'leadId' = ${row.leadId}`,
          ),
        );
      for (const attach of attaches) {
        await voidMove(tx, { auditId: attach.id, by: input.actorUserId, reason: "The person was taken off the opportunity." });
      }
    }
  }

  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "deal.contact_removed",
    entityType: "deal",
    entityId: input.dealId,
    before: { contactId: input.contactId, leadId: row.leadId },
  });

  return { removed: true };
}

/**
 * What converting a lead can do instead of minting another opportunity (Bastian,
 * three people from one Midfin meeting, converted one by one, became
 * three Qualified opportunities where he wanted one carrying all three).
 *
 * - `opportunities`: the open ones at the lead's company (the lead's, else its
 *   person's), and any the person is already on; oldest first.
 * - `meetingMates`: the other open leads at that company who sat a discovery
 *   meeting with this one (`meetingKey`: one calendar event at one time, else
 *   one company at one time), a recorded miss on either side left out.
 * - `suggestedDealId`: the only open opportunity, else the only one already
 *   carrying somebody from that meeting, else none (the person picks).
 */
export interface ConvertChoices {
  opportunities: Array<{ id: string; title: string; stage: string; people: string[] }>;
  suggestedDealId: string | null;
  meetingMates: Array<{ leadId: string; name: string }>;
}

const MISSED = ["no_show", "cancelled", "rescheduled"];

export async function convertChoices(db: DbOrTx, leadId: string): Promise<ConvertChoices> {
  const name = dsql<string>`trim(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, ''))`;
  const [lead] = await db
    .select({ contactId: leads.contactId, companyId: dsql<string | null>`coalesce(${leads.companyId}, ${contacts.companyId})` })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return { opportunities: [], suggestedDealId: null, meetingMates: [] };

  const attached = db.select({ dealId: dealContacts.dealId }).from(dealContacts).where(eq(dealContacts.contactId, lead.contactId));
  const open = await db
    .select({ id: deals.id, title: deals.title, stage: pipelineStages.name, primary: name })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .where(
      and(
        eq(deals.status, "open"),
        or(
          lead.companyId ? eq(deals.companyId, lead.companyId) : undefined,
          eq(deals.contactId, lead.contactId),
          inArray(deals.id, attached),
        ),
      ),
    )
    .orderBy(deals.createdAt, deals.id);
  const extra = open.length
    ? await db
        .select({ dealId: dealContacts.dealId, name })
        .from(dealContacts)
        .innerJoin(contacts, eq(contacts.id, dealContacts.contactId))
        .where(inArray(dealContacts.dealId, open.map((o) => o.id)))
        .orderBy(dealContacts.createdAt)
    : [];
  const opportunities = open.map((o) => ({
    id: o.id,
    title: o.title,
    stage: o.stage,
    people: [o.primary, ...extra.filter((e) => e.dealId === o.id).map((e) => e.name)],
  }));

  // The meetings this lead sat (or has not missed), then everybody else at the
  // company on one of them.
  const meeting = {
    id: discoveryMeetings.id,
    googleEventId: discoveryMeetings.googleEventId,
    companyId: discoveryMeetings.companyId,
    scheduledAt: discoveryMeetings.scheduledAt,
  };
  const mine = lead.companyId
    ? await db
        .select(meeting)
        .from(discoveryMeetings)
        .where(and(eq(discoveryMeetings.leadId, leadId), notInArray(discoveryMeetings.outcome, MISSED)))
    : [];
  const keys = new Set(mine.map(meetingKey));
  const theirs = keys.size
    ? await db
        .select({ ...meeting, leadId: leads.id, status: leads.status, dealId: leads.qualifiedDealId, name })
        .from(discoveryMeetings)
        .innerJoin(leads, eq(leads.id, discoveryMeetings.leadId))
        .innerJoin(contacts, eq(contacts.id, leads.contactId))
        .where(
          and(
            dsql`coalesce(${leads.companyId}, ${contacts.companyId}) = ${lead.companyId}`,
            ne(leads.id, leadId),
            ne(leads.contactId, lead.contactId),
            notInArray(discoveryMeetings.outcome, MISSED),
          ),
        )
        .orderBy(leads.createdAt)
    : [];
  const sat = theirs.filter((m) => keys.has(meetingKey(m)));
  const meetingMates = [
    ...new Map(
      sat
        .filter((m) => m.status !== STAGE_KEY.converted && m.status !== STAGE_KEY.disqualified)
        .map((m) => [m.leadId, { leadId: m.leadId, name: m.name }]),
    ).values(),
  ];
  // ponytail: "clearly the match" = the only open opportunity a meeting mate was converted into.
  const matched = new Set(sat.map((m) => m.dealId).filter((id) => id && opportunities.some((o) => o.id === id)));
  const suggestedDealId =
    opportunities.length === 1 ? opportunities[0]!.id : matched.size === 1 ? ([...matched][0] as string) : null;
  return { opportunities, suggestedDealId, meetingMates };
}

export interface DealContactOption {
  /** `lead:<id>` or `contact:<id>` — the form posts this verbatim. */
  value: string;
  label: string;
  /** Same company as the deal. Those are the ones being looked for. */
  sameCompany: boolean;
}

interface DealContactPicker {
  options: DealContactOption[];
  /** A list hit the cap, so the person being looked for may not be in it. */
  truncated: boolean;
}

/**
 * Who can be added to this opportunity.
 *
 * Open leads first, because that is the case Bastian described — a second person
 * from the same meeting who has their own lead row. Contacts follow, for the
 * people who never came in as one.
 *
 * Same-company entries are flagged rather than filtered: Tomas is at Fairview
 * Promotions like Kofi, so he should be at the top, but the picker must not
 * refuse someone whose company was recorded differently or not at all.
 *
 * Ordering alone is not enough to find anybody on a real database. Past a few
 * hundred people the cap cuts the list before Tomas's letter comes up and there
 * is no way to reach him, so the search narrows it in the database rather than in
 * the rendered `<select>`, and a cut list says it was cut instead of pretending
 * to be everyone.
 */
export async function dealContactOptions(
  db: DbOrTx,
  dealId: string,
  filters: { search?: string; limit?: number } = {},
): Promise<DealContactPicker> {
  const limit = filters.limit ?? 200;
  const [deal] = await db
    .select({ contactId: deals.contactId, companyId: deals.companyId })
    .from(deals)
    .where(eq(deals.id, dealId))
    .limit(1);
  if (!deal) return { options: [], truncated: false };

  const taken = db
    .select({ contactId: dealContacts.contactId })
    .from(dealContacts)
    .where(eq(dealContacts.dealId, dealId));

  const name = dsql<string>`trim(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, ''))`;
  const sameCompany = dsql<boolean>`${contacts.companyId} IS NOT DISTINCT FROM ${deal.companyId}`;

  // The same fields the option label shows, so what you typed is what you read.
  const q = filters.search?.trim();
  const matches = q
    ? or(
        contactNameLike(`%${q}%`),
        ilike(contacts.email, `%${q}%`),
        ilike(companies.name, `%${q}%`),
      )
    : undefined;

  // One row past the cap: enough to know the list was cut without paying for a
  // count, and without calling 200 exact matches "truncated".
  const leadRows = await db
    .select({ id: leads.id, name, company: companies.name, sameCompany })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(
      and(
        notInArray(leads.status, [STAGE_KEY.converted, STAGE_KEY.disqualified]),
        ne(leads.contactId, deal.contactId),
        notInArray(leads.contactId, taken),
        matches,
      ),
    )
    .orderBy(desc(sameCompany), leads.createdAt)
    .limit(limit + 1);

  // Anyone with an open lead is offered ABOVE as a lead. Offering them here too
  // gives two entries that read the same and behave differently, so the contact
  // list excludes them.
  const hasOpenLead = db
    .select({ contactId: leads.contactId })
    .from(leads)
    .where(notInArray(leads.status, [STAGE_KEY.converted, STAGE_KEY.disqualified]));

  const contactRows = await db
    .select({ id: contacts.id, name, company: companies.name, sameCompany })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(
      and(
        ne(contacts.id, deal.contactId),
        notInArray(contacts.id, taken),
        notInArray(contacts.id, hasOpenLead),
        matches,
      ),
    )
    .orderBy(desc(sameCompany), contacts.firstName)
    .limit(limit + 1);

  const label = (r: { name: string; company: string | null }, kind: string) =>
    `${r.name || "(no name)"}${r.company ? ` — ${r.company}` : ""} · ${kind}`;
  const leadKind = renameLead("lead", (await getSettings(db)).leadNoun);

  return {
    options: [
      ...leadRows.slice(0, limit).map((r) => ({
        value: `lead:${r.id}`,
        label: label(r, leadKind),
        sameCompany: Boolean(r.sameCompany),
      })),
      ...contactRows.slice(0, limit).map((r) => ({
        value: `contact:${r.id}`,
        label: label(r, "contact"),
        sameCompany: Boolean(r.sameCompany),
      })),
    ],
    truncated: leadRows.length > limit || contactRows.length > limit,
  };
}

/**
 * The deal a Corsac document belongs on, for the person who opened or signed it.
 *
 * Paper Fennec drew (play 17) belongs to the deal it was drawn for, found by the
 * document id — the two systems reconcile without a search. Only a document
 * somebody made by hand in Corsac falls back to the person's open deal.
 *
 * The case that decides it: one buyer on two open opportunities, each with its
 * own NDA. By email alone both documents land on the older one, and the owner
 * of the newer one hears about neither. By document id each lands on its own
 * deal — and so on its own pipeline's brand — whether that deal is open or not.
 *
 * Opened and signed both come through here, so a document's view and its
 * signature always land on the same record.
 */
export async function dealForCorsacDocument(
  db: DbOrTx,
  documentId: string,
  contactId: string,
): Promise<
  | { id: string; ownerId: string | null; open: boolean; paperId: string | null; paperKind: PaperKind | null }
  | undefined
> {
  const [paper] = await db
    .select({
      id: dealPapers.dealId,
      ownerId: deals.ownerId,
      status: deals.status,
      paperId: dealPapers.id,
      paperKind: dealPapers.kind,
    })
    .from(dealPapers)
    .innerJoin(deals, eq(deals.id, dealPapers.dealId))
    .where(eq(dealPapers.corsacDocumentId, documentId))
    .limit(1);
  if (paper) {
    return {
      id: paper.id,
      ownerId: paper.ownerId,
      open: paper.status === "open",
      paperId: paper.paperId,
      paperKind: paper.paperKind,
    };
  }
  const open = await openDealForContact(db, contactId);
  return open ? { ...open, open: true, paperId: null, paperKind: null } : undefined;
}
