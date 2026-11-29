import { eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, users } from "@/db/schema";
import { actionError } from "@codefox/shared/http/action";
import { enforceRequired } from "@/modules/data-model/required";
import { DealError, moveDealStage, updateDeal } from "@/modules/deals/service";
import { advanceLeadStatus, assignLead, LeadError, type LeadWorkingStage } from "@/modules/leads/service";
import { renameOpportunity } from "@/modules/leads/noun";
import { getStage } from "@/modules/pipelines/service";
import { getSettings } from "@/modules/settings/registry";

/**
 * Assign or move a selection of leads or opportunities in one go (the
 * Phase 2 smoke test: a manager of a team of four could only delete or
 * disqualify a selection). Each record goes through the service its single
 * action uses, in its own savepoint, so one that is refused is left as it was
 * and the rest still change; the answer counts both and says why.
 *
 * As many as the bulk enrich takes in a run (`lusha/bulk.ts`).
 */
export const BULK_LIMIT = 200;

export interface BulkResult {
  /** How many changed. */
  done: number;
  /** How many were left as they were. */
  refused: number;
  /** Why, each sentence once. */
  reasons: string[];
}

/** Every id once, at most `BULK_LIMIT` of them; `refuse` words the refusal for the caller's records. */
function selection(ids: readonly string[], refuse: (text: string) => Error): string[] {
  const unique = [...new Set(ids.map(String).filter(Boolean))];
  if (unique.length > BULK_LIMIT) throw refuse(`Select at most ${BULK_LIMIT} at a time; ${unique.length} were sent.`);
  return unique;
}

/** Run `one` per id in its own savepoint, collecting each refusal's sentence. */
async function each(tx: DbOrTx, ids: readonly string[], fallback: string, one: (sp: DbOrTx, id: string) => Promise<void>): Promise<BulkResult> {
  const reasons = new Set<string>();
  let done = 0;
  for (const id of ids) {
    try {
      await tx.transaction((sp) => one(sp, id));
      done += 1;
    } catch (err) {
      reasons.add(actionError(err, fallback).error);
    }
  }
  return { done, refused: ids.length - done, reasons: [...reasons] };
}

/** A new owner who is on the team: an active account, or nobody (back to the shared inbox). */
async function checkOwner(tx: DbOrTx, ownerId: string | null, refuse: (text: string) => Error): Promise<void> {
  if (!ownerId) return;
  const [owner] = await tx.select({ disabledAt: users.disabledAt }).from(users).where(eq(users.id, ownerId)).limit(1);
  if (!owner || owner.disabledAt) throw refuse("That person is not an active member of the team; list_users names who is.");
}

export async function bulkAssignLeads(
  tx: DbOrTx,
  input: { leadIds: readonly string[]; ownerId: string | null; actorUserId: string },
): Promise<BulkResult> {
  const refuse = (text: string) => new LeadError(text);
  const ids = selection(input.leadIds, refuse);
  await checkOwner(tx, input.ownerId, refuse);
  return each(tx, ids, "Could not change the owner.", (sp, leadId) =>
    assignLead(sp, { leadId, ownerId: input.ownerId, actorUserId: input.actorUserId }),
  );
}

/**
 * The stepper's move, per lead: a move back is recorded as unanswered (nobody
 * was asked whether the earlier move was a mistake), and a stage that needs a
 * blank required field leaves that lead where it was.
 */
export async function bulkMoveLeads(
  tx: DbOrTx,
  input: { leadIds: readonly string[]; to: LeadWorkingStage; actorUserId: string },
): Promise<BulkResult> {
  const ids = selection(input.leadIds, (text) => new LeadError(text));
  return each(tx, ids, "Could not move the lead.", async (sp, leadId) => {
    await advanceLeadStatus(sp, { leadId, to: input.to, actorUserId: input.actorUserId });
    await enforceRequired(sp, "lead", leadId);
  });
}

/** The table's Owner cell, per opportunity: `updateDeal` with the owner alone, as `assignDealOwnerAction`. */
export async function bulkAssignDeals(
  tx: DbOrTx,
  input: { dealIds: readonly string[]; ownerId: string | null; actorUserId: string },
): Promise<BulkResult> {
  const refuse = (text: string) => new DealError(text);
  const ids = selection(input.dealIds, refuse);
  await checkOwner(tx, input.ownerId, refuse);
  return each(tx, ids, "Could not change the owner.", async (sp, dealId) => {
    await updateDeal(sp, dealId, { ownerId: input.ownerId }, input.actorUserId);
    await enforceRequired(sp, "deal", dealId, { ownerId: input.ownerId });
  });
}

/**
 * The board's move, per opportunity: the state machine, the won and handoff
 * rules, the stage's required fields, automations and stage history all come
 * from `moveDealStage` as for one card. A stage belongs to one pipeline, so a
 * selection with any opportunity of another pipeline is refused whole rather
 * than half moved.
 */
export async function bulkMoveDeals(
  tx: DbOrTx,
  input: { dealIds: readonly string[]; toStageId: string; lostReason?: string; actorUserId: string },
): Promise<BulkResult> {
  const noun = (await getSettings(tx)).opportunityNoun;
  const refuse = (text: string) => new DealError(renameOpportunity(text, noun));
  const ids = selection(input.dealIds, refuse);
  const stage = await getStage(tx, input.toStageId);
  if (!stage) throw refuse("Stage not found; list_pipelines names each pipeline's stages.");
  if (ids.length) {
    const rows = await tx.select({ pipelineId: deals.pipelineId }).from(deals).where(inArray(deals.id, ids));
    const elsewhere = rows.filter((r) => r.pipelineId !== stage.pipelineId).length;
    if (elsewhere) {
      throw refuse(
        `${elsewhere === 1 ? "1 opportunity is" : `${elsewhere} opportunities are`} in another pipeline than “${stage.name}”, so nothing moved. Select one pipeline's opportunities at a time.`,
      );
    }
  }
  return each(tx, ids, "Could not move the opportunity.", async (sp, dealId) => {
    const moved = await moveDealStage(sp, { dealId, toStageId: stage.id, lostReason: input.lostReason, actorUserId: input.actorUserId });
    if (!moved.ok) throw new DealError(moved.error);
    await enforceRequired(sp, "deal", dealId);
  });
}
