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
import { predictionJobKey } from "@/modules/predictions/service";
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
 * Whether entering this stage hands the deal to Pulse: the stage's flag, and
 * only where Pulse is configured. The seed marks Qualified on every install,
 * and without this an instance with no Pulse still ran the stage's half of the
 * handoff. A lead whose contact had no company could not be converted, the
 * refusal naming Pulse, and every deal that entered was stamped with its
 * company, which deals_pulse_fennec_company_stable_ck then froze and a company
 * merge refused to move, for a qualification nothing would ever send.
 * (`sendPulseEvent` throws on purpose while Pulse is unconfigured, so queueing
 * the event anyway would only dead-letter it.) The company and owner a win
 * needs are still `wonRefusal`'s, on every instance.
 */
function isHandoffStage(stage: { pulseHandoffTrigger: boolean } | null | undefined): boolean {
  return !!stage?.pulseHandoffTrigger && features.pulseHandoff();
}

/** Only for a stage `isHandoffStage` accepts, so only where Pulse is configured. */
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
 * Play 18: tell Pulse the opportunity was won, as `opportunity.signed` — the
 * event its discovery channel has been waiting for since the qualified one.
 *
 * On the win, not on the signature: Pulse's schema requires the agreed start
 * date, which a signature cannot supply and confirmation does. `signedAt` is
 * the SOW's own time when Corsac told us of one, else the moment it was won.
 *
 * Every entry into won sends one, and so does every later change to the
 * agreed start date of a won deal — Pulse applies an event whose `signedAt` is
 * not older than the one it holds, which is how a corrected date reaches the
 * team that has to staff it. Same gate as the qualified event: an instance
 * with no Pulse queues nothing.
 */
async function enqueueWonHandoff(
  tx: DbOrTx,
  deal: Pick<Deal, "id" | "pulseFennecCompanyId">,
  signedAt: Date,
  agreedStartAt: Date,
): Promise<void> {
  if (!features.pulseHandoff() || !deal.pulseFennecCompanyId) return;
  // Never tell Pulse an older signedAt than it was already told: it ignores an
  // event older than the one it holds, silently. That happens when the SOW's
  // stamp lands after a win somebody made by hand (the nightly sync is up to a
  // day late): the win went out with its own time, and the signature's time is
  // earlier. So every later send — a correction, a re-win — carries the latest
  // time already sent.
  // ponytail: the outbox is the record of what Pulse was told; if job_outbox
  // ever gets a retention sweep, keep the value on the deal instead.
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
    // Not `pulse-signed:` — jobs from before the cutover still hold
    // those keys, and a conflict would silently drop this one.
    { idempotencyKey: `pulse-won:${deal.id}:${eventId}` },
  );
}

export async function getDeal(db: DbOrTx, id: string): Promise<Deal | null> {
  const rows = await db.select().from(deals).where(eq(deals.id, id)).limit(1);
  return rows[0] ?? null;
}

/**
 * A refusal `createDeal` writes for whoever is creating or converting: the
 * form shows it, and `mcp/errors.ts` lets an agent read it: `qualify_lead`
 * on a company-less lead answered "Tool qualify_lead failed." while the
 * convert form said why.
 */
export class DealError extends Error {}

export async function createDeal(
  tx: DbOrTx,
  input: DealInput,
  opts: {
    actorUserId?: string | null;
    source?: string;
    partnerId?: string | null;
    /**
     * When it was opened, for history brought in from elsewhere (a CSV's
     * Created column, FNC-527): it was made, entered its stage and last
     * touched then, and its timeline entry and milestones say so. Left out, it is now.
     */
    at?: Date;
    /**
     * History, not a deal starting today (a CSV's closed opportunities): it is
     * recorded as any other, but nothing reacts to it: no automation rule, no
     * prediction, no Pulse handoff, so neither do the handoff stage's guards.
     */
    quiet?: boolean;
  } = {},
): Promise<string> {
  // Default to the pipeline's first stage when none is given.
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
    // Referral attribution — inherited on convert from lead/contact/company (see
    // qualifyLead). Not a user-facing create field; only internal callers pass it.
    partnerId: opts.partnerId ?? null,
    location: input.location ?? null,
    title: input.title.trim(),
    valueCentimes: input.value ? parseAmountToCentimes(input.value) : null,
    // Refused here rather than by the schema: the currencies this instance bills
    // in are a settings row, not a literal union, so the browser form and the
    // `create_deal` MCP tool both have to reach the same guard.
    currency: await resolveCurrency(tx, input.currency),
    expectedClose: input.expectedClose ?? null,
    status: stage.isWon ? "won" : stage.isLost ? "lost" : "open",
    // Every lost-deal consumer keys off lost_at, not status: the win/loss
    // report, the win-back queue, closedInWindow. moveDeal has always stamped
    // it; creating straight into a closed-lost stage did not, so those deals
    // were stored status='lost' with lost_at NULL and counted nowhere.
    lostAt: stage.isLost ? at : null,
    createdAt: at,
    stageEnteredAt: at,
    lastActivityAt: at,
  });

  // The milestone log: an opportunity made without a lead (by hand, from
  // acquisition, over MCP) still counts, with proof "manual", which is how the
  // funnel tells one with no discovery behind it. A conversion records its own
  // row, naming the lead, once its audit row exists (`qualifyLead`). Made
  // straight into Negotiation / Decision or lost, it proves that step too.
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
    // Advisory Claude prediction (brief §11). Unique key per change so newer
    // changes queue a fresh prediction; the worker reads the latest deal state.
    // ponytail: unique-per-change keys, add minute-bucket coalescing if volume grows.
    await enqueueJob(
      tx,
      "deal.predict",
      { dealId: id },
      {
        idempotencyKey: predictionJobKey(id),
        maxAttempts: 3,
      },
    );
  }
  // An opportunity can be what makes its company a client in Library (modules/library/events.ts).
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
 * What stands between a deal and a won stage, in the words every surface shows
 * — the stage buttons, the board, MCP and play 18's Confirm. Only the first
 * refusal, in this order. Pure, so the deal page can disable Confirm with the
 * reason before anybody presses it.
 */
export function wonRefusal(
  deal: Pick<Deal, "pulseDiscoveryChannelId" | "companyId" | "pulseFennecCompanyId" | "ownerId" | "agreedStartAt">,
  /** The won stage's "Needs a company to win" (DEAL-16, migration 0197). */
  needsCompany: boolean,
  /**
   * A win brought in as history (a CSV's closed opportunities, dated and
   * quiet): delivery is told nothing about it, so the Pulse guards and the
   * agreed start, which exist only for that telling, do not apply.
   */
  history = false,
): string | null {
  const pulse = features.pulseHandoff() && !history;
  // The two Pulse guards exist so delivery has heard of the client before it is
  // won. An instance with no Pulse has no delivery to tell, and nothing would
  // ever write the channel id: without this condition no deal could be won
  // there at all (play 18, W-5: "with Pulse unconfigured, the win still
  // happens and no job is queued").
  if (pulse) {
    if (!deal.pulseDiscoveryChannelId) {
      return "Pulse qualification has not completed. Open the Job queue to retry the failed handoff before marking the opportunity won";
    }
    if (!deal.companyId || deal.pulseFennecCompanyId !== deal.companyId) {
      return "The opportunity company does not match its Pulse qualification";
    }
  }
  // The handoff stage checks these on the way in, but an owner can be cleared
  // after it, and a deal can reach won without ever passing through it — on an
  // instance with no Pulse nothing checked either. Before the date, so the
  // banner, the stage button and a dateless resolve_stage_proposal all give
  // the same first refusal. A disabled owner still counts: on a won deal the
  // owner is who made the sale, and the pushes that chase one already go past
  // a rep who has left (`dealTarget`).
  if (needsCompany && !deal.companyId) return "Select a company before marking the opportunity won";
  if (!deal.ownerId) return "Assign an owner before marking the opportunity won";
  // Only Pulse needs the date: its `opportunity.signed` event cannot be sent
  // without one (`pulse/contract.ts`). Nothing else does — the kickoff's title
  // leaves it out when there is none — so an instance with no Pulse wins
  // without it.
  if (pulse && !deal.agreedStartAt) return AGREED_START_REFUSAL;
  return null;
}

/** `wonRefusal`'s missing date: the move asks for it (the fill-in popup, `agreedStartAt` over MCP), not only Edit. */
export const AGREED_START_REFUSAL = "Set the agreed start date before marking the opportunity won";

/**
 * Move a deal between stages through the pipeline state machine.
 * Writes the timeline activity, analytics funnel event, audit row and
 * enqueues automation evaluation — all in the caller's transaction.
 */
export async function moveDealStage(
  tx: DbOrTx,
  input: {
    dealId: string;
    toStageId: string;
    actorUserId?: string | null;
    lostReason?: string;
    /** system moves (webhooks) bypass nothing but record the actor differently */
    reason?: string;
    /**
     * A person's answer to "Was the earlier move a mistake?", asked on a move
     * back. Left out, it is recorded as null: nobody answered.
     */
    earlierMoveWasMistake?: boolean | null;
    /**
     * An admin reshaping the pipeline, not the deal moving (`archiveStage`,
     * Corwin): the move is recorded as any other (timeline, audit row,
     * funnel event), but nothing reacts to it: no automation rule, no Pulse
     * handoff, no milestone.
     */
    quiet?: boolean;
    /** The agreed start, given with a move to won so the move itself can carry it. Ignored on any other move. */
    agreedStartAt?: Date;
    /**
     * When the move happened, for history brought in from elsewhere (a CSV's
     * closed opportunities, FNC-527): the stage entered, won or lost on that
     * date, and the timeline entry dated with it. Left out, it is now.
     */
    at?: Date;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Locked: two moves of one deal at once — a Confirm and a board drag — must
  // not both read it open and both win it.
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
  // History brought in from elsewhere: dated, and nothing reacts to it, delivery included.
  const history = Boolean(input.quiet && input.at);
  if (toStage.isWon && input.agreedStartAt) deal.agreedStartAt = input.agreedStartAt;
  if (toStage.isWon) {
    const refusal = wonRefusal(deal, toStage.needsCompany, history);
    if (refusal) return { ok: false, error: refusal };
  }

  // A person's move back carries their answer and the forward moves it undoes
  // onto its audit row, read before that row is written. Judged by today's
  // stage order: the audit rows keep stage ids, not the positions they had.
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
      // An option's key where the text names one (DEAL-05).
      lostReason: toStage.isLost ? (input.lostReason !== undefined ? await lostReasonValue(tx, input.lostReason) : deal.lostReason) : null,
      updatedAt: now,
    })
    .where(eq(deals.id, deal.id));

  // The suite event feed: the one place a deal's stage is written (a same-stage move was refused above).
  await emitSuiteEvent(tx, {
    type: "fennec.deal.stage_changed",
    subject: { dealId: deal.id, pipelineId: deal.pipelineId },
    data: { fromStageId: fromStage.id, toStageId: toStage.id },
  });

  // The timeline line and the audit row; the audit id is the milestone proof below.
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

  // The milestone log. A move back answered "it was a mistake" voids what the
  // moves it undoes proved, what earlier moves back above its stage proved, and
  // the stage the deal was opened in when it takes that back; any move back
  // then proves the stage it lands on if nothing there counts
  // (`recordMoveBack`), so a lost deal reopened into Negotiation / Decision
  // with "No" counts there. A forward move into the negotiation stage, won or
  // lost proves that step. Won fills in negotiation, and each fills in the
  // pipeline's own steps with its role (PROC-08); none says anything of a route step.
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
  // Play 18: a deal that reaches a proposed stage settles that proposal —
  // confirmed, however it got there — and a deal that closes settles every
  // other one as overtaken; each proposal's task goes with it, so nobody is
  // chased for a decided deal.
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
  // Play 18, W-6: a deal leaving won takes its kickoff with it — delivery must
  // not be asked to start work nobody sold. The row stays (one per deal, ever);
  // a re-win opens it again with the new dates.
  if (fromStage.isWon && !toStage.isWon) {
    await tx
      .update(tasks)
      .set({
        // Won → lost is refused by the state machine, so leaving won is a reopen.
        title: `Kickoff cancelled for ${deal.title}: the opportunity was reopened`,
        completedAt: now,
      })
      .where(and(eq(tasks.dealId, deal.id), eq(tasks.slaKind, "kickoff"), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
  }
  // With Pulse configured, the guards above have already refused a win without
  // a qualified Pulse company and an agreed start date. A win brought in as
  // history skipped them, and tells delivery nothing.
  if (toStage.isWon && deal.agreedStartAt && !history) {
    await enqueueWonHandoff(tx, deal, deal.sowSignedAt ?? now, deal.agreedStartAt);
  }
  // Re-predict on a stage change (brief §11), but not once the deal has closed —
  // a won/lost deal has no forecast to make. On close, backfill the latest
  // prediction's actual outcome so forecast accuracy can be scored (brief §18).
  if (!toStage.isWon && !toStage.isLost) {
    await enqueueJob(
      tx,
      "deal.predict",
      { dealId: deal.id },
      {
        idempotencyKey: predictionJobKey(deal.id),
        maxAttempts: 3,
      },
    );
  } else {
    await tx.execute(dsql`
      UPDATE deal_predictions SET actual_outcome = ${toStage.isWon ? "won" : "lost"}
      WHERE id = (
        SELECT id FROM deal_predictions WHERE deal_id = ${deal.id}
        ORDER BY created_at DESC LIMIT 1
      )
    `);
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
  },
  actorUserId: string,
): Promise<void> {
  // Locked, as moveDealStage locks it: an edit that read the deal open while a
  // win was still committing would pass the won-deal checks below and then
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
  // Only while Pulse is configured, as on the win (`wonRefusal`), and only an
  // edit that clears the date: a won deal that never had one (won before Pulse
  // was configured) stays editable.
  if (before.status === "won" && patch.agreedStartAt !== undefined && !nextAgreedStartAt && features.pulseHandoff()) {
    throw new Error("An agreed start date is required for a won opportunity");
  }
  if (before.pulseFennecCompanyId && patch.companyId !== undefined && patch.companyId !== before.companyId) {
    throw new Error("The company cannot change after Pulse qualification has been queued");
  }
  // Resolved before the comparison below, so "usd" is not read as a change away
  // from "USD" and an unconfigured code is refused before anything else runs.
  const nextCurrency =
    patch.currency !== undefined
      ? await resolveCurrency(tx, patch.currency, before.currency)
      : before.currency;
  // A payout row copies the deal's currency at the moment it is recorded
  // (`partner_payouts.currency`, migration 0050) and is never summed across
  // currencies afterwards. Letting the deal's currency move once payouts exist
  // makes a single deal carry payouts in two currencies, which is a shape the
  // schema's own comment forbids and which no total on any page can honestly
  // render. Correcting a currency after money has moved means clawing the
  // payments back first.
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
    // The kickoff's title carries the start date delivery plans around, and
    // stops naming one that was cleared (only possible with no Pulse).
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
  // A company set on the opportunity takes the rows it had counted under its own
  // id. Only when it changed: the edit form posts the company on every save.
  if (patch.companyId && patch.companyId !== before.companyId) {
    await rekeyDeal(tx, id);
    await announceIfClient(tx, patch.companyId);
  }
  // Re-predict when the value or expected close moves on an open deal (brief §11).
  if (before.status === "open" && (patch.value !== undefined || patch.expectedClose !== undefined)) {
    await enqueueJob(
      tx,
      "deal.predict",
      { dealId: id },
      {
        idempotencyKey: predictionJobKey(id),
        maxAttempts: 3,
      },
    );
  }
}

/**
 * Bastian's Win-Back Hub (#4): save the qualitative loss capture on a
 * closed-lost opportunity. Only provided keys are written (each nullable so
 * fields can be cleared); the original closed-lost row is otherwise unchanged.
 * Audited like the other deal edits.
 */
export async function updateWinbackDetails(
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
 * Delete an opportunity: a test, a duplicate or one made by mistake (Bastian,
 * the test opportunity sitting in the pipeline skews the count). A
 * real one that ended is marked lost instead. Admins only: the screen action
 * and `delete_deal` both check.
 *
 * Every row that names the opportunity, and what happens to it:
 * - Refused: partner payouts recorded against it (money paid, and nothing
 *   deletes a payout), and an NDA or SOW sent for signature or signed (its
 *   paper sent or completed, or the signed-SOW stamp), unless it is a test
 *   record, whose paperwork is practice.
 * - Kept, the link emptied: what is on a person's timeline (activities with a
 *   contact: notes, calls, emails, meetings, the lead history converting moved
 *   onto it, and the system lines, which are history), calls, synced email,
 *   analytics events, the acquisition prospect it came from, the audit trail,
 *   and the milestone rows (Bastian's rule 2), voided instead when it carried
 *   its own test flag (rule 7), as a deleted test lead's are.
 * - Put back: a lead converted into it returns to the stage it was converted
 *   from (Discovery sat, or the one an attach kept on `deal_contacts`), a
 *   working lead again, so no converted lead is left without an opportunity.
 * - Deleted with it: its tasks, quotes and uploaded documents (the file stays
 *   on disk, served by nothing, as `deleteProposal` leaves it), its NDA and SOW
 *   rows, the other people on it, predictions, stage proposals, sequence
 *   enrolments, activities that name nobody, and the partner attribution on
 *   the row itself.
 * Pulse is told when it was handed one (`opportunity.deleted`, queued here):
 * it removes the folder it opened for it if nothing was put in it, and marks
 * it otherwise. A handoff still queued is not sent (`sendPulseEvent`). A
 * Corsac document stays in Corsac.
 *
 * Each person on it gets one timeline line saying it was deleted. Audited
 * `deal.deleted` with what the row said.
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

  // Its milestone rows lose the link that marked them test, so they are voided while it is there.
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
  // Handed to Pulse (the qualification stamps the company it went with): its
  // Discovery folder would otherwise point at a deal that no longer exists
  // (two duplicates qualified and deleted left two in production).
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
  // Fields linking to it are cleared (Corwin).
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

/**
 * A lost opportunity's win-back details as a person sends them (the deal page's Win-back card and
 * `update_deal_winback`): each field absent is left alone, blank clears it. Six of the seven belong to the `winBack`
 * module and are dropped while it is off; `lostReason` does not, since it is on the deal's status badge on a core page.
 * Refused in words when a field is the wrong shape.
 */
export async function updateWinbackFromInput(
  tx: DbOrTx,
  dealId: string,
  raw: Record<keyof WinbackUpdate, string | null | undefined>,
  actorUserId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const on = features.module("winBack");
  const parsed = winbackUpdateSchema.safeParse({
    lostReason: raw.lostReason,
    detailedExplanation: on ? raw.detailedExplanation : undefined,
    objections: on ? raw.objections : undefined,
    competitor: on ? raw.competitor : undefined,
    previousProposal: on ? raw.previousProposal : undefined,
    whatWouldChange: on ? raw.whatWouldChange : undefined,
    suggestedWinbackDate: on ? raw.suggestedWinbackDate : undefined,
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  await updateWinbackDetails(tx, dealId, parsed.data, actorUserId);
  return { ok: true };
}
