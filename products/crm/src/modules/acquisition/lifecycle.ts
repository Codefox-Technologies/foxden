import { and, desc, eq, inArray, isNull, sql as dsql } from "drizzle-orm";
import { businessDayBounds, firstResponseDueAt } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import {
  acquisitionCampaignProspects,
  acquisitionCampaigns,
  acquisitionProspectCompanies,
  acquisitionProspectDispositions,
  companies,
  contacts,
  tasks,
} from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { findOrCreateCompany } from "@/modules/contacts/service";
import { createDeal } from "@/modules/deals/service";
import { createInboundLead } from "@/modules/leads/service";
import { notifyUsers } from "@/modules/notifications/service";
import { completeTask, createTask } from "@/modules/tasks/service";
import { countSurfacedOnDay, getCampaignProspectForScoring } from "./repository";
import { assertProspectTransition, recomputeCampaignProspect } from "./service";
import { isOfferedOption } from "@/modules/settings/option-lists";
import { newId } from "@/common/ids";
import { seesTeam } from "@/modules/auth/sees-team";
import { identityClaimsForProspect } from "./repository";
import { normalizeDomain } from "./identity";

async function lockCampaignProspect(tx: DbOrTx, id: string): Promise<void> {
  await tx.execute(
    dsql`SELECT id FROM acquisition_campaign_prospects WHERE id = ${id} FOR UPDATE`,
  );
}

async function lockProspectCompany(tx: DbOrTx, id: string): Promise<void> {
  await tx.execute(
    dsql`SELECT id FROM acquisition_prospect_companies WHERE id = ${id} FOR UPDATE`,
  );
}

async function lockCampaignCapacity(tx: DbOrTx, campaignId: string): Promise<void> {
  await tx.execute(
    dsql`SELECT pg_advisory_xact_lock(hashtext(${`acquisition-cap:${campaignId}`}))`,
  );
}

export async function lockCampaignProspectForMutation(
  tx: DbOrTx,
  campaignProspectId: string,
) {
  let context = await getCampaignProspectForScoring(tx, campaignProspectId);
  if (!context) throw new Error("Prospect not found");
  await lockCampaignCapacity(tx, context.campaign.id);
  await lockCampaignProspect(tx, campaignProspectId);
  context = await getCampaignProspectForScoring(tx, campaignProspectId);
  if (!context) throw new Error("Prospect not found");
  return context;
}

/**
 * Their own prospects, or anyone's for an admin or a manager (PLAT-07), as the inbox lists them: what every prospect
 * button and its MCP tool check before they change one. Locks the prospect for the change that follows.
 */
export async function assertProspectAccess(
  tx: DbOrTx,
  campaignProspectId: string,
  user: { id: string; role: string; seesTeam?: boolean | null },
): Promise<void> {
  const context = await lockCampaignProspectForMutation(tx, campaignProspectId);
  if (!seesTeam(user) && context.match.ownerId !== user.id) {
    throw new Error("Prospect access denied");
  }
}

/** Give a prospect to someone, or to nobody (`ownerId` null): the prospect page's owner menu, an admin's. */
export async function assignProspect(tx: DbOrTx, campaignProspectId: string, ownerId: string | null, actorUserId: string): Promise<void> {
  const before = (await lockCampaignProspectForMutation(tx, campaignProspectId)).match;
  const assigned = await tx
    .update(acquisitionCampaignProspects)
    .set({ ownerId, updatedAt: new Date() })
    .where(eq(acquisitionCampaignProspects.id, campaignProspectId))
    .returning({ id: acquisitionCampaignProspects.id });
  if (assigned.length === 0) throw new Error("Prospect not found");
  await writeAudit(tx, {
    actorUserId,
    action: "acquisition.prospect_assigned",
    entityType: "acquisition_campaign_prospect",
    entityId: campaignProspectId,
    before: { ownerId: before.ownerId },
    after: { ownerId },
  });
}

export async function acceptProspect(
  tx: DbOrTx,
  input: {
    campaignProspectId: string;
    actorUserId: string;
    selectedCompanyId?: string | null;
    ownerId?: string | null;
    rejectionOverrideReason?: string;
  },
  now = new Date(),
): Promise<{ companyId: string; taskId: string }> {
  let context = await lockCampaignProspectForMutation(tx, input.campaignProspectId);
  if (context.match.status === "accepted" && context.match.acceptedCompanyId) {
    return {
      companyId: context.match.acceptedCompanyId,
      taskId: context.match.contactFindingTaskId ?? "",
    };
  }
  await lockProspectCompany(tx, context.prospect.id);
  const refreshedContext = await getCampaignProspectForScoring(tx, input.campaignProspectId);
  if (!refreshedContext) throw new Error("Prospect not found");
  context = refreshedContext;
  assertProspectTransition(
    context.match.status,
    "accepted",
    input.rejectionOverrideReason,
  );
  if (context.campaign.dryRun) throw new Error("Dry-run prospects cannot be accepted");
  if (context.campaign.modelVersion === 2) {
    if (context.match.eligibilityStatus !== "eligible") throw new Error("Prospect is not eligible");
    if (context.match.identityGateStatus !== "passed" && !input.selectedCompanyId) {
      throw new Error("Identity review requires an existing company selection");
    }
    if (context.match.freshnessStatus === "stale" || (context.match.scoreExpiresAt && context.match.scoreExpiresAt <= now)) {
      throw new Error("Prospect evidence is stale");
    }
  }
  if (context.prospect.identityConfidence === "ambiguous" && !input.selectedCompanyId) {
    throw new Error("Ambiguous identity requires an existing company selection");
  }

  let companyId = input.selectedCompanyId ?? context.prospect.companyId;
  if (
    input.selectedCompanyId &&
    context.prospect.companyId &&
    input.selectedCompanyId !== context.prospect.companyId
  ) {
    throw new Error("Prospect is already linked to a different CRM company");
  }
  if (companyId) {
    const selected = (
      await tx.select().from(companies).where(eq(companies.id, companyId)).limit(1)
    )[0];
    if (!selected) throw new Error("Selected company not found");
  } else {
    const claims = await identityClaimsForProspect(tx, context.prospect.id);
    const domains = new Set(
      claims
        .filter((claim) => ["verified_domain", "website_domain", "product_domain"].includes(claim.claimType))
        .map((claim) => claim.normalizedValue),
    );
    if (domains.size > 0) {
      const candidates = await tx.select().from(companies);
      const matched = candidates.filter((candidate) => {
        const domain = normalizeDomain(candidate.website);
        return domain ? domains.has(domain) : false;
      });
      if (matched.length > 1) throw new Error("Multiple CRM companies match verified identity claims");
      companyId = matched[0]?.id ?? null;
    }
  }
  if (!companyId) {
    await tx.execute(
      dsql`SELECT pg_advisory_xact_lock(hashtext(${`company:${context.prospect.normalizedName}`}))`,
    );
    companyId = await findOrCreateCompany(tx, context.prospect.displayName);
  }
  const ownerId = input.ownerId ?? context.match.ownerId ?? context.campaign.defaultOwnerId;
  const taskId = await createTask(tx, {
    title: `Find a decision-maker at ${context.prospect.displayName}`,
    body: `Accepted from acquisition signals in campaign: ${context.campaign.name}`,
    subjectType: "company",
    subjectId: companyId,
    ownerId,
    createdBy: input.actorUserId,
    dueAt: firstResponseDueAt(now),
  });

  await tx
    .update(acquisitionProspectCompanies)
    .set({ companyId, updatedAt: now })
    .where(eq(acquisitionProspectCompanies.id, context.prospect.id));
  await tx
    .update(acquisitionCampaignProspects)
    .set({
      status: "accepted",
      acceptedCompanyId: companyId,
      contactFindingTaskId: taskId,
      ownerId,
      decisionActorId: input.actorUserId,
      acceptedAt: now,
      reviewNotes: input.rejectionOverrideReason ?? context.match.reviewNotes,
      updatedAt: now,
    })
    .where(eq(acquisitionCampaignProspects.id, context.match.id));
  await recordActivity(tx, {
    kind: "system",
    subjectType: "company",
    subjectId: companyId,
    actorUserId: input.actorUserId,
    title: "Acquisition prospect accepted",
    payload: {
      acquisitionCampaignId: context.campaign.id,
      acquisitionProspectId: context.match.id,
      score: context.match.score,
    },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "acquisition.prospect_accepted",
    entityType: "acquisition_campaign_prospect",
    entityId: context.match.id,
    before: { status: context.match.status },
    after: { status: "accepted", companyId, taskId },
  });
  return { companyId, taskId };
}

export async function dismissProspect(
  tx: DbOrTx,
  campaignProspectId: string,
  actorUserId: string,
  /** A key of the `acquisition_disposition` list (PART-18), offered beside the Dismiss button. */
  category: string,
  reason: string,
  now = new Date(),
): Promise<void> {
  if (!(await isOfferedOption(tx, "acquisition_disposition", category))) throw new Error("dismissal_reason_not_offered");
  const context = await lockCampaignProspectForMutation(tx, campaignProspectId);
  assertProspectTransition(context.match.status, "dismissed");
  await tx
    .update(acquisitionCampaignProspects)
    .set({
      status: "dismissed",
      reviewNotes: reason.trim().slice(0, 2_000),
      dispositionReason: category,
      decisionActorId: actorUserId,
      dismissedAt: now,
      updatedAt: now,
    })
    .where(eq(acquisitionCampaignProspects.id, campaignProspectId));
  await tx.insert(acquisitionProspectDispositions).values({
    id: newId("acqdisp"),
    campaignProspectId,
    category,
    notes: reason.trim().slice(0, 2_000) || null,
    actorUserId,
  });
  await writeAudit(tx, {
    actorUserId,
    action: "acquisition.prospect_dismissed",
    entityType: "acquisition_campaign_prospect",
    entityId: campaignProspectId,
    before: { status: context.match.status },
    after: { status: "dismissed", category, reason: reason.trim().slice(0, 500) },
  });
}

/** What an accepted prospect became: an opportunity, or a lead on a campaign whose prospects become leads (PART-16). */
type ProspectConversion = { kind: "deal" | "lead"; id: string };

export async function convertProspect(
  tx: DbOrTx,
  input: { campaignProspectId: string; contactId: string; actorUserId: string },
  now = new Date(),
): Promise<ProspectConversion> {
  const context = await lockCampaignProspectForMutation(tx, input.campaignProspectId);
  // Converted already: what it became, once (a prospect's status, not a lead stage).
  const done = context.match.status === "converted" ? (context.match.convertedDealId ?? context.match.convertedLeadId) : null;
  if (done) return { kind: context.match.convertedDealId ? "deal" : "lead", id: done };
  assertProspectTransition(context.match.status, "converted");
  const companyId = context.match.acceptedCompanyId ?? context.prospect.companyId;
  if (!companyId) throw new Error("Accepted company is missing");
  await tx.execute(dsql`SELECT id FROM contacts WHERE id = ${input.contactId} FOR UPDATE`);
  const contact = (
    await tx.select().from(contacts).where(eq(contacts.id, input.contactId)).limit(1)
  )[0];
  if (!contact || contact.companyId !== companyId) {
    throw new Error("Contact must belong to the accepted company");
  }
  const company = (await tx.select().from(companies).where(eq(companies.id, companyId)).limit(1))[0];
  if (!company) throw new Error("Company not found");
  const ownerId = context.match.ownerId ?? context.campaign.defaultOwnerId ?? undefined;
  // The campaign says what an accepted prospect becomes (PART-16): a
  // lead that works through the funnel like any other, or an opportunity on
  // the campaign's pipeline, as every campaign made earlier does.
  let converted: ProspectConversion;
  if (context.campaign.acceptAs === "lead") {
    const lead = await createInboundLead(tx, {
      existingContact: { contactId: contact.id, companyId },
      firstName: contact.firstName,
      lastName: contact.lastName,
      brandId: context.campaign.brandId,
      source: "outbound",
      sourceDetail: `acquisition:${context.campaign.id}`,
      ownerId: ownerId ?? null,
      actorUserId: input.actorUserId,
      // We reach out to them: there is no enquiry to answer.
      createSlaTask: false,
    });
    converted = { kind: "lead", id: lead.leadId };
  } else {
    const dealId = await createDeal(
      tx,
      {
        title: `${company.name} - ${context.campaign.name}`,
        pipelineId: context.campaign.targetPipelineId,
        contactId: contact.id,
        companyId,
        ownerId,
        // No currency: an automated capture has no opinion about one, so it takes
        // the instance's default. Naming "USD" here used to be free and is not
        // any more — an instance that does not bill in USD would have the whole
        // acquisition run refused by the currency guard.
      },
      {
        actorUserId: input.actorUserId,
        source: `linkedin-acquisition:${context.campaign.id}`,
      },
    );
    converted = { kind: "deal", id: dealId };
  }
  if (context.match.contactFindingTaskId) {
    const task = (
      await tx
        .select()
        .from(tasks)
        .where(eq(tasks.id, context.match.contactFindingTaskId))
        .limit(1)
    )[0];
    if (task && !task.completedAt) {
      await completeTask(tx, task.id, input.actorUserId);
    }
  }
  await tx
    .update(acquisitionCampaignProspects)
    .set({
      status: "converted",
      ...(converted.kind === "deal" ? { convertedDealId: converted.id } : { convertedLeadId: converted.id }),
      convertedAt: now,
      decisionActorId: input.actorUserId,
      updatedAt: now,
    })
    .where(eq(acquisitionCampaignProspects.id, context.match.id));
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "acquisition.prospect_converted",
    entityType: "acquisition_campaign_prospect",
    entityId: context.match.id,
    before: { status: context.match.status },
    after: { status: "converted", contactId: contact.id, ...(converted.kind === "deal" ? { dealId: converted.id } : { leadId: converted.id }) },
  });
  return converted;
}

export async function releaseQueuedProspects(tx: DbOrTx, now = new Date()): Promise<number> {
  const campaigns = await tx
    .select()
    .from(acquisitionCampaigns)
    .where(
      and(
        eq(acquisitionCampaigns.enabled, true),
        eq(acquisitionCampaigns.dryRun, false),
        isNull(acquisitionCampaigns.archivedAt),
      ),
    );
  let released = 0;
  const bounds = businessDayBounds(now);
  for (const campaign of campaigns) {
    await lockCampaignCapacity(tx, campaign.id);
    const surfaced = await countSurfacedOnDay(tx, campaign.id, bounds.start, bounds.end);
    const available = Math.max(0, campaign.dailyCap - surfaced);
    if (available === 0) continue;
    const candidates = await tx
      .select({ id: acquisitionCampaignProspects.id })
      .from(acquisitionCampaignProspects)
      .where(
        and(
          eq(acquisitionCampaignProspects.campaignId, campaign.id),
          eq(acquisitionCampaignProspects.status, "queued"),
        ),
      )
      .orderBy(desc(acquisitionCampaignProspects.score), desc(acquisitionCampaignProspects.updatedAt))
      .limit(Math.max(available * 3, available));
    for (const candidate of candidates) await recomputeCampaignProspect(tx, candidate.id, now);
    const newlyReady = candidates.length > 0 ? await tx
      .select({ id: acquisitionCampaignProspects.id })
      .from(acquisitionCampaignProspects)
      .where(and(
        inArray(acquisitionCampaignProspects.id, candidates.map((row) => row.id)),
        eq(acquisitionCampaignProspects.status, "action_ready"),
        eq(acquisitionCampaignProspects.lastSurfacedAt, now),
      ))
      : [];
    if (newlyReady.length === 0) continue;
    released += newlyReady.length;
    await notifyUsers(tx, campaign.defaultOwnerId ? [campaign.defaultOwnerId] : "admins", {
      title: `${newlyReady.length} new company prospect${newlyReady.length === 1 ? "" : "s"}`,
      body: `${campaign.name} has new action-ready acquisition signals.`,
      url: `/acquisition?campaign=${campaign.id}&status=action_ready`,
    });
  }
  return released;
}
