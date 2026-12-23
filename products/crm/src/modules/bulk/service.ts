import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, leads, tasks, users } from "@/db/schema";
import { actionError } from "@codefox/shared/http/action";
import { enforceRequired } from "@/modules/data-model/required";
import { DealError, moveDealStage, updateDeal } from "@/modules/deals/service";
import { advanceLeadStatus, assignLead, LeadError, type LeadWorkingStage } from "@/modules/leads/service";
import { quoteValueOnWin, takeQuoteValue, type QuoteValueQuestion } from "@/modules/proposals/deal-value";
import { quoteFigure } from "@/modules/proposals/quote-figure";
import { renameOpportunity } from "@/modules/leads/noun";
import { getStage } from "@/modules/pipelines/service";
import { getSettings } from "@/modules/settings/registry";
import { updateTask } from "@/modules/tasks/service";

/**
 * Each record goes through the service its single action uses, in its own savepoint, so one that is
 * refused is left as it was and the rest still change. The limit matches the bulk enrich
 * (`lusha/bulk.ts`).
 */
export const BULK_LIMIT = 200;

export interface BulkResult {
  done: number;
  refused: number;
  /** Why, each sentence once. */
  reasons: string[];
}

/** `refuse` words the refusal for the caller's records. */
function selection(ids: readonly string[], refuse: (text: string) => Error): string[] {
  const unique = [...new Set(ids.map(String).filter(Boolean))];
  if (unique.length > BULK_LIMIT) throw refuse(`Select at most ${BULK_LIMIT} at a time; ${unique.length} were sent.`);
  return unique;
}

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

/** An active account, or nobody (back to the shared inbox). */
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

/** A move back is recorded as unanswered, because nobody was asked whether the earlier move was a mistake. */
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
 * A stage belongs to one pipeline, so a selection with any opportunity of another pipeline is refused
 * whole rather than half moved.
 */
export async function bulkMoveDeals(
  tx: DbOrTx,
  input: { dealIds: readonly string[]; toStageId: string; lostReason?: string; /** "Use the quotes' figures": each figure as the person read it (`quoteFigure`), by opportunity. */ quoteValues?: Readonly<Record<string, string>>; actorUserId: string },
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
    const quote = input.quoteValues ? await quoteValueOnWin(sp, { dealId, toStageId: stage.id }) : null;
    // Only a figure they read is ever taken.
    if (quote && input.quoteValues?.[dealId] !== quoteFigure(quote)) throw refuse("A quote changed while you chose. Move those opportunities again to see its figure.");
    if (quote) await takeQuoteValue(sp, dealId, quote, input.actorUserId);
    const moved = await moveDealStage(sp, { dealId, toStageId: stage.id, lostReason: input.lostReason, actorUserId: input.actorUserId });
    if (!moved.ok) throw new DealError(moved.error);
    await enforceRequired(sp, "deal", dealId);
  });
}

export interface BulkWinQuestion {
  dealId: string;
  title: string;
  question: QuoteValueQuestion;
}

/** What a bulk win asks first: each opportunity it could win whose quote says another figure than it does. */
export async function bulkWinQuestion(db: DbOrTx, input: { dealIds: readonly string[]; toStageId: string }): Promise<BulkWinQuestion[]> {
  const ids = selection(input.dealIds, (text) => new DealError(text));
  const stage = await getStage(db, input.toStageId);
  if (!ids.length || !stage?.isWon) return [];
  const asked: BulkWinQuestion[] = [];
  for (const deal of await db.select({ id: deals.id, title: deals.title }).from(deals).where(and(inArray(deals.id, ids), eq(deals.status, "open"), eq(deals.pipelineId, stage.pipelineId)))) {
    const question = await quoteValueOnWin(db, { dealId: deal.id, toStageId: input.toStageId });
    if (question) asked.push({ dealId: deal.id, title: deal.title, question });
  }
  return asked;
}

export async function heldBy(tx: DbOrTx, userId: string): Promise<{ deals: string[]; leads: string[]; tasks: string[] }> {
  const [openDeals, openLeads, openTasks] = await Promise.all([
    tx.select({ id: deals.id }).from(deals).where(and(eq(deals.ownerId, userId), eq(deals.status, "open"))),
    tx.select({ id: leads.id }).from(leads).where(and(eq(leads.ownerId, userId), isNull(leads.qualifiedDealId), isNull(leads.disqualifiedAt))),
    tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.ownerId, userId), isNull(tasks.completedAt), isNull(tasks.dismissedAt))),
  ]);
  return { deals: openDeals.map((r) => r.id), leads: openLeads.map((r) => r.id), tasks: openTasks.map((r) => r.id) };
}

/**
 * No limit, since nobody selected them. `actorUserId` is the Owner who asked when they have an account
 * here, else null. Leads go first: a lead takes its open reply task with it. Nothing is sent to a contact.
 */
export async function handOverRecords(
  tx: DbOrTx,
  input: { fromUserId: string; toUserId: string; actorUserId: string | null },
): Promise<{ deals: BulkResult; leads: BulkResult; tasks: BulkResult }> {
  await checkOwner(tx, input.toUserId, (text) => new LeadError(text));
  const held = await heldBy(tx, input.fromUserId);
  const movedLeads = await each(tx, held.leads, "Could not change the owner.", (sp, leadId) =>
    assignLead(sp, { leadId, ownerId: input.toUserId, actorUserId: input.actorUserId }),
  );
  const movedDeals = await each(tx, held.deals, "Could not change the owner.", async (sp, dealId) => {
    await updateDeal(sp, dealId, { ownerId: input.toUserId }, input.actorUserId);
  });
  // Read again: the leads' reply tasks have moved already.
  const still = await heldBy(tx, input.fromUserId);
  const movedTasks = await each(tx, still.tasks, "Could not change the owner.", async (sp, taskId) => {
    const result = await updateTask(sp, taskId, { ownerId: input.toUserId }, input.actorUserId);
    if (!result.ok) throw new Error(result.error);
  });
  return { deals: movedDeals, leads: movedLeads, tasks: { ...movedTasks, done: movedTasks.done + (held.tasks.length - still.tasks.length) } };
}
