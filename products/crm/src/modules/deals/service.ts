import { emitSuiteEvent } from "@/modules/suite-events/service";
import { and, asc, eq, inArray, isNotNull, isNull, sql as dsql } from "drizzle-orm";
import { lostReasonValue } from "./lost-reasons";
import { relinkRelations } from "@/modules/custom-fields/service";
import { newId } from "@/common/ids";
import { parseAmountToCentimes } from "@/common/money";
import type { DbOrTx } from "@/db/client";
import { activities, companies, contacts, dealContacts, deals, jobOutbox, pipelines, pipelineStages, stageProposals, tasks, users } from "@/db/schema";
import { env, features } from "@/config/env";
import { moveBackAnswer, recordActivity, recordStageChange, trackEvent, writeAudit } from "@/modules/activities/service";
import { enqueueJob } from "@/modules/jobs/service";
import { announceIfClient } from "@/modules/library/events";
import { record, recordMoveBack, recordOpeningStage, rekeyDeal, voidMove, voidOpening, voidTestDeal } from "@/modules/milestones/service";
import { dealMoveStep } from "@/modules/milestones/steps";
import { dealHasPayouts } from "@/modules/partners/repository";
import { kickoffTitle } from "./kickoff-title";
import { pulseStartAt } from "@/modules/pulse/contract";
import { canTransition, getStage } from "@/modules/pipelines/service";
import { dealStageRank } from "@/modules/pipelines/stage-moves";
import { roleOf } from "@/modules/pipelines/roles";
import { getSettings, resolveCurrency } from "@/modules/settings/registry";
import { renameOpportunity } from "@/modules/leads/noun";
import { isTestDeal } from "@/modules/test-records/service";
import type { DealInput, WinbackUpdate } from "./validation";
import { winbackUpdateSchema } from "./validation";
import { stageSql } from "@/modules/leads/stage-sql";
import { closingPaperName } from "@/modules/paper/kinds";

export type Deal = typeof deals.$inferSelect;

function opportunityUrl(dealId: string): string {
  return `${env().APP_ORIGIN.replace(/\/$/, "")}/deals/${dealId}`;
}

/**
 * The stage's flag, and only where Pulse is configured: the seed marks Qualified on every install, and
 * without this check an instance with no Pulse would refuse a lead with no company and stamp every deal
 * with one that cannot change. `sendPulseEvent` throws while Pulse is unconfigured, so queueing the event
 * would only dead-letter it.
 */
function isHandoffStage(stage: { pulseHandoffTrigger: boolean } | null | undefined): boolean {
  return !!stage?.pulseHandoffTrigger && features.pulseHandoff();
}

async function enqueueQualifiedHandoff(
  tx: DbOrTx,
  deal: Pick<Deal, "id" | "title" | "companyId" | "contactId" | "ownerId" | "pulseFennecCompanyId">,
  qualifiedAt: Date,
): Promise<void> {
  if (!deal.companyId) throw new Error("Select a company before entering the Pulse handoff stage");
  if (!deal.ownerId) throw new Error("Assign an owner before entering the Pulse handoff stage");

  const [company, owner] = await Promise.all([
    tx
      .select({ id: companies.id, name: companies.name })
      .from(companies)
      .where(eq(companies.id, deal.companyId))
      .limit(1),
    tx
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, deal.ownerId))
      .limit(1),
  ]);
  if (!company[0]) throw new Error("Selected company was not found");
  if (!owner[0]) throw new Error("Selected owner was not found");
  if (deal.pulseFennecCompanyId && deal.pulseFennecCompanyId !== company[0].id) {
    throw new Error("The Pulse qualification is already tied to a different company");
  }

  await tx
    .update(deals)
    .set({ pulseFennecCompanyId: company[0].id, updatedAt: new Date() })
    .where(eq(deals.id, deal.id));

  const occurredAt = qualifiedAt.toISOString();
  await enqueueJob(
    tx,
    "pulse.opportunity_qualified",
    {
      eventId: newId("evt"),
      eventType: "opportunity.qualified",
      version: 1,
      occurredAt,
      data: {
        fennecCompanyId: company[0].id,
        companyName: company[0].name,
        fennecOpportunityId: deal.id,
        opportunityName: deal.title,
        opportunityUrl: opportunityUrl(deal.id),
        owner: {
          fennecUserId: owner[0].id,
          name: owner[0].name,
          email: owner[0].email,
        },
        qualifiedAt: occurredAt,
      },
    },
    { idempotencyKey: `pulse-qualified:${deal.id}` },
  );
}

/**
 * On the win, not on the signature: Pulse requires the agreed start date, which only confirmation
 * supplies. `signedAt` is the SOW's own time when known, else the moment it was won. Every entry into won
 * sends one, and so does every later change to the start date of a won deal: Pulse applies an event whose
 * `signedAt` is not older than the one it holds.
 */
async function enqueueWonHandoff(
  tx: DbOrTx,
  deal: Pick<Deal, "id" | "pulseFennecCompanyId">,
  signedAt: Date,
  agreedStartAt: Date,
): Promise<void> {
  if (!features.pulseHandoff() || !deal.pulseFennecCompanyId) return;
  // Never an older signedAt than Pulse was already told: it silently ignores one. The SOW's stamp can land
  // after a win made by hand, with an earlier time, so every later send carries the latest time sent. The
  // outbox is that record: if job_outbox ever gets a retention sweep, keep the value on the deal instead.
  const [told] = await tx
    .select({ at: dsql<string | null>`max(${jobOutbox.payload}->'data'->>'signedAt')` })
    .from(jobOutbox)
    .where(
      and(
        eq(jobOutbox.kind, "pulse.opportunity_won"),
        dsql`${jobOutbox.payload}->'data'->>'fennecOpportunityId' = ${deal.id}`,
      ),
    );
  const candidate = signedAt.toISOString();
  const sentAt = told?.at && told.at > candidate ? told.at : candidate;
  const eventId = newId("evt");
  await enqueueJob(
    tx,
    "pulse.opportunity_won",
    {
      eventId,
      eventType: "opportunity.signed",
      version: 1,
      occurredAt: new Date().toISOString(),
      data: {
        fennecCompanyId: deal.pulseFennecCompanyId,
        fennecOpportunityId: deal.id,
        signedAt: sentAt,
        agreedStartAt: pulseStartAt(agreedStartAt),
        opportunityUrl: opportunityUrl(deal.id),
      },
    },
    // Not `pulse-signed:`: older jobs still hold those keys, and a conflict would silently drop this one.
    { idempotencyKey: `pulse-won:${deal.id}:${eventId}` },
  );
}

export async function getDeal(db: DbOrTx, id: string): Promise<Deal | null> {
  const rows = await db.select().from(deals).where(eq(deals.id, id)).limit(1);
  return rows[0] ?? null;
}

/** Shown on the form, and passed on to an agent by `mcp/errors.ts`. */
export class DealError extends Error {}

export async function createDeal(
  tx: DbOrTx,
  input: DealInput,
  opts: {
    actorUserId?: string | null;
    source?: string;
    partnerId?: string | null;
    /**
     * For history brought in from elsewhere: it was made, entered its stage and last touched then. Left out,
     * it is now.
     */
    at?: Date;
    /**
     * History, not a deal starting today: it is recorded as any other, but no automation rule, prediction or
     * Pulse handoff reacts, so the handoff stage's guards do not apply.
     */
    quiet?: boolean;
  } = {},
): Promise<string> {
  let stageId = input.stageId;
  if (!stageId) {
    const first = await tx
      .select()
      .from(pipelineStages)
      .where(and(eq(pipelineStages.pipelineId, input.pipelineId), isNull(pipelineStages.archivedAt)))
      .orderBy(asc(pipelineStages.position))
      .limit(1);
    if (!first[0]) throw new DealError("Pipeline has no stages");
    stageId = first[0].id;
  }
  const stage = await getStage(tx, stageId);
  if (!stage || stage.pipelineId !== input.pipelineId) {
    throw new DealError("Stage does not belong to the pipeline");
  }

  if (stage.archivedAt) throw new DealError(`${stage.name} is archived: pick another stage`);

  const pipeline = (await tx.select().from(pipelines).where(eq(pipelines.id, input.pipelineId)).limit(1))[0];
  if (!pipeline) throw new DealError("Pipeline not found");
  if (pipeline.archivedAt) throw new DealError(`${pipeline.name} is archived: pick another pipeline`);

  const id = newId("dl");
  const at = opts.at ?? new Date();
  const handoff = isHandoffStage(stage) && !opts.quiet;
  let companyId = input.companyId ?? null;
  if (!companyId) {
    const [contact] = await tx
      .select({ companyId: contacts.companyId })
      .from(contacts)
      .where(eq(contacts.id, input.contactId))
      .limit(1);
    companyId = contact?.companyId ?? null;
  }
  if (handoff && !companyId) {
    throw new DealError("Select a company before creating an opportunity in the Pulse handoff stage");
  }
  if (handoff && !input.ownerId) {
    throw new DealError("Assign an owner before creating an opportunity in the Pulse handoff stage");
  }
  if (stage.isWon) {
    throw new DealError(
      features.pulseHandoff()
        ? "Create the opportunity in an active stage, set its agreed start date, then mark it won"
        : "Create the opportunity in an active stage, then mark it won",
    );
  }
  await tx.insert(deals).values({
    id,
    pipelineId: input.pipelineId,
    stageId,
    contactId: input.contactId,
    companyId,
    ownerId: input.ownerId ?? null,
    // Inherited on convert (see qualifyLead). Not a user-facing create field; only internal callers pass it.
    partnerId: opts.partnerId ?? null,
    location: input.location ?? null,
    title: input.title.trim(),
    valueCentimes: input.value ? parseAmountToCentimes(input.value) : null,
    // Refused here rather than by the schema: the currencies are a settings row, so the form and the MCP tool
    // must reach the same guard.
    currency: await resolveCurrency(tx, input.currency),
    expectedClose: input.expectedClose ?? null,
    status: stage.isWon ? "won" : stage.isLost ? "lost" : "open",
    // Every lost-deal consumer keys off lost_at, not status, so a deal created straight into a lost stage must
    // be stamped too.
    lostAt: stage.isLost ? at : null,
    createdAt: at,
    stageEnteredAt: at,
    lastActivityAt: at,
  });

  // An opportunity made without a lead still counts in the milestone log, with proof "manual". A conversion
  // records its own row once its audit row exists (`qualifyLead`). Made straight into Negotiation or lost,
  // it proves that step too.
  if (!opts.source?.startsWith("lead_qualified:")) {
    await record(tx, { step: "opportunity", happenedAt: at, proof: "manual", dealId: id });
    await recordOpeningStage(tx, { happenedAt: at, proof: "manual", dealId: id });
  }

  await recordActivity(tx, {
    kind: "system",
    subjectType: "deal",
    subjectId: id,
    contactId: input.contactId,
    dealId: id,
    actorUserId: opts.actorUserId ?? null,
    // The template takes the workspace's word before the stage name goes in: a stage is the admin's own words.
    title: `${renameOpportunity("Opportunity created in", (await getSettings(tx)).opportunityNoun)} ${stage.name}`,
    payload: { source: opts.source },
    occurredAt: at,
  });
  await trackEvent(tx, "deal_created", {
    brandId: pipeline.brandId,
    contactId: input.contactId,
    dealId: id,
    pipelineId: pipeline.id,
    stageId,
  });
  if (!opts.quiet) {
    await enqueueJob(tx, "automation.evaluate", {
      trigger: "deal_created",
      dealId: id,
      contactId: input.contactId,
      pipelineSlug: pipeline.slug,
      stageSlug: stage.slug,
      stageRole: roleOf(stage),
      source: opts.source,
    });
  }
  // An opportunity can make its company a client in Library (modules/library/events.ts).
  if (companyId) await announceIfClient(tx, companyId);
  if (handoff) {
    await enqueueQualifiedHandoff(
      tx,
      {
        id,
        title: input.title.trim(),
        companyId,
        contactId: input.contactId,
        ownerId: input.ownerId ?? null,
        pulseFennecCompanyId: null,
      },
      at,
    );
  }

  return id;
}

/**
 * In the words every surface shows; only the first refusal, in this order. Pure, so the page can disable
 * Confirm with the reason.
 */
export function wonRefusal(
  deal: Pick<Deal, "pulseDiscoveryChannelId" | "companyId" | "pulseFennecCompanyId" | "ownerId" | "agreedStartAt">,
  /** The won stage's "Needs a company to win". */
  needsCompany: boolean,
  /**
   * A win brought in as history: delivery is told nothing, so the Pulse guards and the agreed start do not
   * apply.
   */
  history = false,
): string | null {
  const pulse = features.pulseHandoff() && !history;
  // The Pulse guards exist so delivery has heard of the client before the win. Without Pulse nothing would
  // ever write the channel id, and no deal could be won.
  if (pulse) {
    if (!deal.pulseDiscoveryChannelId) {
      return "Pulse qualification has not completed. Open the Job queue to retry the failed handoff before marking the opportunity won";
    }
    if (!deal.companyId || deal.pulseFennecCompanyId !== deal.companyId) {
      return "The opportunity company does not match its Pulse qualification";
    }
  }
  // The handoff stage checks these on the way in, but an owner can be cleared after it and a deal can reach
  // won without it. Before the date, so every surface gives the same first refusal. A disabled owner still
  // counts: on a won deal the owner is who made the sale.
  if (needsCompany && !deal.companyId) return "Select a company before marking the opportunity won";
  if (!deal.ownerId) return "Assign an owner before marking the opportunity won";
  // Only Pulse needs the date (`pulse/contract.ts`), so an instance with no Pulse wins without it.
  if (pulse && !deal.agreedStartAt) return AGREED_START_REFUSAL;
  return null;
}

/** The move asks for it (the fill-in popup, `agreedStartAt` over MCP), not only Edit. */
export const AGREED_START_REFUSAL = "Set the agreed start date before marking the opportunity won";

/** Timeline, funnel event, audit row and automation evaluation are all in the caller's transaction. */
export async function moveDealStage(
  tx: DbOrTx,
  input: {
    dealId: string;
    toStageId: string;
    actorUserId?: string | null;
    lostReason?: string;
    /** system moves (webhooks) bypass nothing but record the actor differently */
    reason?: string;
    /** Left out, it is recorded as null: nobody answered. */
    earlierMoveWasMistake?: boolean | null;
    /**
     * An admin reshaping the pipeline (`archiveStage`): recorded as any other move, but no automation rule,
     * Pulse handoff or milestone reacts.
     */
    quiet?: boolean;
    /** Given with a move to won; ignored on any other move. */
    agreedStartAt?: Date;
    /** For history brought in from elsewhere. Left out, it is now. */
    at?: Date;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Locked: a Confirm and a board drag at once must not both read it open and both win it.
  const [deal] = await tx.select().from(deals).where(eq(deals.id, input.dealId)).for("update").limit(1);
  if (!deal) return { ok: false, error: "Deal not found" };

  const [fromStage, toStage] = await Promise.all([getStage(tx, deal.stageId), getStage(tx, input.toStageId)]);
  if (!fromStage || !toStage) return { ok: false, error: "Stage not found" };

  const verdict = canTransition(fromStage, toStage);
  if (!verdict.ok) return { ok: false, error: verdict.reason };

  const now = new Date();
  const newStatus = toStage.isWon ? "won" : toStage.isLost ? "lost" : "open";
  if (isHandoffStage(toStage)) {
    if (!deal.companyId)
      return {
        ok: false,
        error: "Select a company before entering the Pulse handoff stage",
      };
    if (!deal.ownerId)
      return {
        ok: false,
        error: "Assign an owner before entering the Pulse handoff stage",
      };
  }
  // Dated, and nothing reacts to it, delivery included.
  const history = Boolean(input.quiet && input.at);
  if (toStage.isWon && input.agreedStartAt) deal.agreedStartAt = input.agreedStartAt;
  if (toStage.isWon) {
    const refusal = wonRefusal(deal, toStage.needsCompany, history);
    if (refusal) return { ok: false, error: refusal };
  }

  // Read before this move's audit row is written. Judged by today's stage order: the audit rows keep stage
  // ids, not the positions they had.
  let answer: Awaited<ReturnType<typeof moveBackAnswer>> | null = null;
  if (input.actorUserId && dealStageRank(toStage) < dealStageRank(fromStage)) {
    const stages = await tx.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, deal.pipelineId));
    const rank = new Map(stages.map((s) => [s.id, dealStageRank(s)]));
    answer = await moveBackAnswer(tx, {
      action: "deal.stage_changed",
      entityType: "deal",
      entityId: deal.id,
      key: "stageId",
      rank: (id) => rank.get(id) ?? -1,
      target: toStage.id,
      earlierMoveWasMistake: input.earlierMoveWasMistake,
      stageNow: fromStage.id,
    });
  }

  const at = input.at ?? now;
  await tx
    .update(deals)
    .set({
      stageId: toStage.id,
      status: newStatus,
      stageEnteredAt: at,
      wonAt: toStage.isWon ? at : null,
      lostAt: toStage.isLost ? at : null,
      ...(toStage.isWon && input.agreedStartAt ? { agreedStartAt: input.agreedStartAt } : {}),
      // An option's key where the text names one.
      lostReason: toStage.isLost ? (input.lostReason !== undefined ? await lostReasonValue(tx, input.lostReason) : deal.lostReason) : null,
      updatedAt: now,
    })
    .where(eq(deals.id, deal.id));

  // The one place a deal's stage is written.
  await emitSuiteEvent(tx, {
    type: "fennec.deal.stage_changed",
    subject: { dealId: deal.id, pipelineId: deal.pipelineId },
    data: { fromStageId: fromStage.id, toStageId: toStage.id },
  });
  // Won, from open or lost: every way a deal is won comes through here. Not from one won stage to another,
  // and not a `quiet` move: nothing was won today.
  if (toStage.isWon && deal.status !== "won" && !input.quiet) {
    const value = deal.valueCentimes === null ? null : Number(deal.valueCentimes);
    await emitSuiteEvent(tx, {
      type: "fennec.deal.won",
      subject: { dealId: deal.id, companyId: deal.companyId },
      data: { value, currency: value === null ? null : deal.currency },
    });
  }

  // The audit id is the milestone proof below.
  const auditId = await recordStageChange(tx, {
    entity: "deal",
    entityId: deal.id,
    actorUserId: input.actorUserId ?? null,
    activity: {
      kind: "stage_changed",
      subjectType: "deal",
      subjectId: deal.id,
      contactId: deal.contactId,
      dealId: deal.id,
      title: `${fromStage.name} → ${toStage.name}`,
      body: input.reason ?? null,
      payload: { fromStageId: fromStage.id, toStageId: toStage.id },
      occurredAt: at,
    },
    before: { stageId: fromStage.id, status: deal.status },
    after: { ...answer, stageId: toStage.id, status: newStatus },
  });

  const pipeline = (await tx.select().from(pipelines).where(eq(pipelines.id, deal.pipelineId)).limit(1))[0];

  await trackEvent(tx, "deal_stage_changed", {
    brandId: pipeline?.brandId,
    contactId: deal.contactId,
    dealId: deal.id,
    pipelineId: deal.pipelineId,
    stageId: toStage.id,
    payload: { from: fromStage.slug, to: toStage.slug },
  });
  if (toStage.isWon) {
    await trackEvent(tx, "deal_won", {
      brandId: pipeline?.brandId,
      dealId: deal.id,
      pipelineId: deal.pipelineId,
      payload: { valueCentimes: deal.valueCentimes?.toString() ?? null },
    });
  }
  if (toStage.isLost) {
    await trackEvent(tx, "deal_lost", {
      brandId: pipeline?.brandId,
      dealId: deal.id,
      pipelineId: deal.pipelineId,
      payload: { lostReason: input.lostReason ?? null },
    });
  }

  // A move back answered "it was a mistake" voids what the moves it undoes proved, what earlier moves back
  // above its stage proved, and the opening stage when it takes that back. Any move back then proves the
  // stage it lands on if nothing there counts (`recordMoveBack`). Won fills in negotiation, and each fills
  // in the pipeline's own steps with its role.
  if (answer?.earlierMoveMistake) {
    for (const undone of [...answer.undoes, ...answer.undoesMovesBack]) {
      await voidMove(tx, { auditId: undone, by: input.actorUserId ?? null }, now);
    }
    if (answer.undoesOpening) await voidOpening(tx, { dealId: deal.id, by: input.actorUserId ?? null }, now);
  }
  const back = dealStageRank(toStage) < dealStageRank(fromStage) ? dealMoveStep(toStage) : null;
  if (back && !input.quiet) await recordMoveBack(tx, { step: back, auditId, at: now, dealId: deal.id });
  const step = dealStageRank(toStage) > dealStageRank(fromStage) ? dealMoveStep(toStage) : null;
  if (step && !input.quiet) await record(tx, { step, happenedAt: now, proof: "stage_move", proofRef: auditId, dealId: deal.id });

  if (!input.quiet) {
    await enqueueJob(tx, "automation.evaluate", {
      trigger: "deal_stage_changed",
      dealId: deal.id,
      contactId: deal.contactId,
      pipelineSlug: pipeline?.slug,
      fromStageSlug: fromStage.slug,
      stageSlug: toStage.slug,
      stageRole: roleOf(toStage),
      toStageIsTerminal: toStage.isWon || toStage.isLost,
    });
  }

  if (isHandoffStage(toStage) && !input.quiet) {
    await enqueueQualifiedHandoff(tx, deal, now);
  }
  // A deal that reaches a proposed stage confirms that proposal, however it got there, and one that closes
  // settles every other as overtaken; each proposal's task goes with it.
  {
    const settled = await tx
      .update(stageProposals)
      .set({
        resolvedAt: now,
        resolution: dsql`CASE WHEN ${stageProposals.toStageId} = ${toStage.id} THEN 'confirmed' ELSE 'overtaken' END`,
        resolvedBy: input.actorUserId ?? null,
      })
      .where(
        and(
          eq(stageProposals.dealId, deal.id),
          isNull(stageProposals.resolvedAt),
          toStage.isWon || toStage.isLost ? undefined : eq(stageProposals.toStageId, toStage.id),
        ),
      )
      .returning({ taskId: stageProposals.taskId });
    const taskIds = settled.map((r) => r.taskId).filter((id): id is string => Boolean(id));
    if (taskIds.length > 0) {
      await tx.update(tasks).set({ completedAt: now }).where(and(inArray(tasks.id, taskIds), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
    }
  }
  // A deal leaving won cancels its kickoff. The row stays (one per deal, ever); a re-win opens it again with
  // the new dates.
  if (fromStage.isWon && !toStage.isWon) {
    await tx
      .update(tasks)
      .set({
        // The state machine refuses won to lost, so leaving won is a reopen.
        title: `Kickoff cancelled for ${deal.title}: the opportunity was reopened`,
        completedAt: now,
      })
      .where(and(eq(tasks.dealId, deal.id), eq(tasks.slaKind, "kickoff"), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
  }
  // With Pulse configured, the guards above have already refused a win without a qualified company and a
  // start date. A win brought in as history skipped them, and tells delivery nothing.
  if (toStage.isWon && deal.agreedStartAt && !history) {
    await enqueueWonHandoff(tx, deal, deal.sowSignedAt ?? now, deal.agreedStartAt);
  }

  return { ok: true };
}

export async function updateDeal(
  tx: DbOrTx,
  id: string,
  patch: {
    title?: string;
    value?: string;
    /** Checked against the instance's configured currencies before it is stored. */
    currency?: string;
    ownerId?: string | null;
    expectedClose?: string | null;
    location?: string | null;
    companyId?: string | null;
    agreedStartAt?: string | null;
    renewsOn?: string | null;
  },
  actorUserId: string | null,
): Promise<void> {
  // Locked, as moveDealStage locks it: an edit that read the deal open while a win was committing could
  // clear the owner, company or date the win had just required.
  const [before] = await tx.select().from(deals).where(eq(deals.id, id)).for("update").limit(1);
  if (!before) throw new Error("Deal not found");
  const stage = await getStage(tx, before.stageId);
  const nextCompanyId = patch.companyId !== undefined ? patch.companyId : before.companyId;
  const nextOwnerId = patch.ownerId !== undefined ? patch.ownerId : before.ownerId;
  const nextAgreedStartAt = patch.agreedStartAt !== undefined ? patch.agreedStartAt : before.agreedStartAt;
  if (isHandoffStage(stage) && !nextCompanyId) {
    throw new Error("A company is required while the opportunity is in the Pulse handoff stage");
  }
  if (isHandoffStage(stage) && !nextOwnerId) {
    throw new Error("An owner is required while the opportunity is in the Pulse handoff stage");
  }
  if (before.status === "won" && !nextCompanyId) {
    throw new Error("A company is required for a won opportunity");
  }
  if (before.status === "won" && !nextOwnerId) {
    throw new Error("An owner is required for a won opportunity");
  }
  // Only while Pulse is configured, and only an edit that clears the date: a won deal that never had one
  // stays editable.
  if (before.status === "won" && patch.agreedStartAt !== undefined && !nextAgreedStartAt && features.pulseHandoff()) {
    throw new Error("An agreed start date is required for a won opportunity");
  }
  if (before.pulseFennecCompanyId && patch.companyId !== undefined && patch.companyId !== before.companyId) {
    throw new Error("The company cannot change after Pulse qualification has been queued");
  }
  // Resolved before the comparison below, so "usd" is not read as a change away from "USD".
  const nextCurrency =
    patch.currency !== undefined
      ? await resolveCurrency(tx, patch.currency, before.currency)
      : before.currency;
  // A payout row copies the deal's currency when it is recorded, so the currency cannot change once payouts
  // exist: one deal would carry two. Claw the payments back first.
  if (
    patch.currency !== undefined &&
    nextCurrency !== before.currency &&
    (await dealHasPayouts(tx, id))
  ) {
    throw new Error("The currency cannot change once payouts have been recorded against this deal");
  }
  const agreedStartChanged =
    patch.agreedStartAt !== undefined &&
    new Date(patch.agreedStartAt ?? 0).getTime() !== (before.agreedStartAt?.getTime() ?? 0);
  const correctedStartAt = patch.agreedStartAt ? new Date(patch.agreedStartAt) : null;
  await tx
    .update(deals)
    .set({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.value !== undefined
        ? {
            valueCentimes: patch.value ? parseAmountToCentimes(patch.value) : null,
          }
        : {}),
      ...(patch.currency !== undefined ? { currency: nextCurrency } : {}),
      ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId } : {}),
      ...(patch.expectedClose !== undefined ? { expectedClose: patch.expectedClose } : {}),
      ...(patch.renewsOn !== undefined ? { renewsOn: patch.renewsOn } : {}),
      ...(patch.location !== undefined ? { location: patch.location } : {}),
      ...(patch.companyId !== undefined ? { companyId: patch.companyId } : {}),
      ...(patch.agreedStartAt !== undefined
        ? {
            agreedStartAt: patch.agreedStartAt ? new Date(patch.agreedStartAt) : null,
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(deals.id, id));
  if (before.status === "won" && agreedStartChanged) {
    if (correctedStartAt) {
      await enqueueWonHandoff(tx, before, before.sowSignedAt ?? before.wonAt ?? new Date(), correctedStartAt);
    }
    // The kickoff's title carries the start date, and stops naming one that was cleared.
    await tx
      .update(tasks)
      .set({ title: kickoffTitle({ ...before, agreedStartAt: correctedStartAt }, await closingPaperName(tx, id)) })
      .where(and(eq(tasks.dealId, id), eq(tasks.slaKind, "kickoff"), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
  }
  await writeAudit(tx, {
    actorUserId,
    action: "deal.updated",
    entityType: "deal",
    entityId: id,
    before: { title: before.title, ownerId: before.ownerId },
    after: { ...patch },
  });
  // Rows counted under the deal's own id move to the company. Only when it changed: the edit form posts the
  // company on every save.
  if (patch.companyId && patch.companyId !== before.companyId) {
    await rekeyDeal(tx, id);
    await announceIfClient(tx, patch.companyId);
  }
}

/** Only provided keys are written, each nullable so it can be cleared. Audited. */
async function updateWinbackDetails(
  tx: DbOrTx,
  id: string,
  patch: WinbackUpdate,
  actorUserId: string,
): Promise<void> {
  const before = await getDeal(tx, id);
  if (!before) throw new Error("Deal not found");
  await tx
    .update(deals)
    .set({
      ...(patch.lostReason !== undefined ? { lostReason: await lostReasonValue(tx, patch.lostReason) } : {}),
      ...(patch.detailedExplanation !== undefined ? { detailedExplanation: patch.detailedExplanation } : {}),
      ...(patch.objections !== undefined ? { objections: patch.objections } : {}),
      ...(patch.competitor !== undefined ? { competitor: patch.competitor } : {}),
      ...(patch.previousProposal !== undefined ? { previousProposal: patch.previousProposal } : {}),
      ...(patch.whatWouldChange !== undefined ? { whatWouldChange: patch.whatWouldChange } : {}),
      ...(patch.suggestedWinbackDate !== undefined ? { suggestedWinbackDate: patch.suggestedWinbackDate } : {}),
      updatedAt: new Date(),
    })
    .where(eq(deals.id, id));
  await writeAudit(tx, {
    actorUserId,
    action: "deal.winback_updated",
    entityType: "deal",
    entityId: id,
    before: {
      lostReason: before.lostReason,
      suggestedWinbackDate: before.suggestedWinbackDate,
    },
    after: { ...patch },
  });
}

/**
 * Admins only: the screen action and `delete_deal` both check. Refused with partner payouts on it, or with
 * an NDA or SOW sent or signed, unless it is a test record. People's timelines, calls, email, the audit
 * trail and milestone rows are kept with the link emptied (a test deal's milestones are voided). A lead
 * converted into it goes back to the stage it came from. Its tasks, quotes, documents, paper rows and
 * other people go with it; a file stays in the store, served by nothing. Pulse is told when it was handed
 * one; a Corsac document stays in Corsac.
 */
export async function deleteDeal(
  tx: DbOrTx,
  input: { dealId: string; actorUserId: string },
): Promise<{ revertedLeads: Array<{ id: string; status: string }> }> {
  const [deal] = await tx.select().from(deals).where(eq(deals.id, input.dealId)).for("update").limit(1);
  if (!deal) throw new DealError("No opportunity has that id.");
  const [held] = await tx.execute<{ paid: boolean; paper: boolean; test: boolean }>(dsql`
    SELECT
      EXISTS (SELECT 1 FROM partner_payouts WHERE deal_id = ${deal.id}) AS paid,
      EXISTS (SELECT 1 FROM deal_papers WHERE deal_id = ${deal.id} AND status IN ('sent', 'completed')) AS paper,
      ${isTestDeal(dsql`${deal.id}`)} AS test`);
  if (held?.paid) {
    throw new DealError("Partner payouts are recorded against this opportunity, so it can't be deleted.");
  }
  if ((held?.paper || deal.sowSignedAt) && !held?.test) {
    throw new DealError(
      "This opportunity has an agreement sent for signature or signed, so it can't be deleted. Mark it lost instead. If it was only ever a test, flag it as a test record first.",
    );
  }

  // Its milestone rows lose the link that marked them test, so void them while it is there.
  if (deal.isTest) await voidTestDeal(tx, { dealId: deal.id, by: input.actorUserId });
  // Before the delete, which takes `deal_contacts` and the stage an attach kept with it.
  const reverted = await tx.execute<{ id: string; status: string }>(dsql`
    UPDATE leads l
    SET status = COALESCE(
          (SELECT dc.lead_prev_status FROM deal_contacts dc WHERE dc.deal_id = ${deal.id} AND dc.lead_id = l.id),
          -- A lead converts from any stage marked so (migration 0145), and its
          -- conversion's audit row says which; meeting held only when none does.
          (SELECT a.before->>'status' FROM audit_events a
            WHERE a.entity_type = 'lead' AND a.entity_id = l.id AND a.action = 'lead.converted'
              AND a.after->>'dealId' = ${deal.id} AND a.before->>'status' <> ${stageSql("converted")}
            ORDER BY a.created_at DESC, a.id DESC LIMIT 1),
          ${stageSql("meeting_held")}
        ),
        qualified_deal_id = NULL,
        qualified_at = NULL,
        updated_at = now()
    WHERE l.qualified_deal_id = ${deal.id} AND l.status = ${stageSql("converted")}
    RETURNING l.id, l.status`);
  const others = await tx
    .select({ contactId: dealContacts.contactId })
    .from(dealContacts)
    .where(eq(dealContacts.dealId, deal.id));
  await tx
    .update(activities)
    .set({ dealId: null })
    .where(and(eq(activities.dealId, deal.id), isNotNull(activities.contactId)));
  await tx.delete(deals).where(eq(deals.id, deal.id));
  // It was handed to Pulse, whose folder would otherwise point at a deal that no longer exists.
  if (deal.pulseFennecCompanyId && features.pulseHandoff()) {
    const deletedAt = new Date().toISOString();
    await enqueueJob(
      tx,
      "pulse.opportunity_deleted",
      {
        eventId: newId("evt"),
        eventType: "opportunity.deleted",
        version: 1,
        occurredAt: deletedAt,
        data: { fennecOpportunityId: deal.id, deletedAt },
      },
      { idempotencyKey: `pulse-deleted:${deal.id}` },
    );
  }
  // Fields linking to it are cleared.
  await relinkRelations(tx, "deal", [deal.id], null, input.actorUserId);

  const deletedWord = renameOpportunity("Opportunity deleted:", (await getSettings(tx)).opportunityNoun);
  for (const contactId of new Set([deal.contactId, ...others.map((o) => o.contactId)])) {
    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: contactId,
      actorUserId: input.actorUserId,
      title: `${deletedWord} ${deal.title}`,
      payload: { deletedDealId: deal.id },
    });
  }
  const revertedLeads = reverted.map((l) => ({ id: l.id, status: l.status }));
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "deal.deleted",
    entityType: "deal",
    entityId: deal.id,
    before: {
      title: deal.title,
      status: deal.status,
      pipelineId: deal.pipelineId,
      stageId: deal.stageId,
      contactId: deal.contactId,
      companyId: deal.companyId,
      ownerId: deal.ownerId,
      valueCentimes: deal.valueCentimes?.toString() ?? null,
      currency: deal.currency,
      partnerId: deal.partnerId,
      isTest: deal.isTest,
    },
    after: { revertedLeads },
  });
  return { revertedLeads };
}

/** An absent field is left alone, a blank one clears. Refused in words when a field is the wrong shape. */
export async function updateWinbackFromInput(
  tx: DbOrTx,
  dealId: string,
  raw: Record<keyof WinbackUpdate, string | null | undefined>,
  actorUserId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = winbackUpdateSchema.safeParse({
    lostReason: raw.lostReason,
    detailedExplanation: raw.detailedExplanation,
    objections: raw.objections,
    competitor: raw.competitor,
    previousProposal: raw.previousProposal,
    whatWouldChange: raw.whatWouldChange,
    suggestedWinbackDate: raw.suggestedWinbackDate,
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  await updateWinbackDetails(tx, dealId, parsed.data, actorUserId);
  return { ok: true };
}
