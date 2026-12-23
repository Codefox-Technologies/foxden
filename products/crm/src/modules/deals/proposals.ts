import { and, desc, eq, isNull, sql as dsql, type SQL } from "drizzle-orm";
import { businessDateString, businessWallClock, firstResponseDueAt, nextSendWindow } from "@/common/business-days";
import { newId } from "@/common/ids";
import { businessTimeZone, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import {
  activities,
  deals,
  pipelineStages,
  stageProposals,
  tasks,
  users,
  type ProposalEvidence,
  type ProposalResolution,
  type StageProposal,
} from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { dealTarget } from "@/modules/document-views/push";
import { enqueueJob } from "@/modules/jobs/service";
import { notifyUsers } from "@/modules/notifications/service";
import { canTransition } from "@/modules/pipelines/service";
import { createTask } from "@/modules/tasks/service";
import { getDeal, moveDealStage, updateDeal, wonRefusal, type Deal } from "./service";
import { readQuoteBesideValue, takeQuoteValue } from "@/modules/proposals/deal-value";
import { quoteFigure } from "@/modules/proposals/quote-figure";
import { closingPaperName } from "@/modules/paper/kinds";
import { thePaper, thePaperFirst } from "@/modules/paper/quote-kind";
import { dateLocale } from "@/common/date-format";

/**
 * A rule proposes a stage; a person makes the move. One row per deal per stage, ever, so a redelivered
 * signature or a dismissed proposal can never propose it again. Confirming is the ordinary
 * `moveDealStage`, every guard included, plus the agreed start date, which Pulse requires and a signature
 * cannot supply.
 */

type Stage = typeof pipelineStages.$inferSelect;
type Refusal = { ok: false; error: string };

/** "15 September", on the business calendar. */
function day(iso: string | undefined): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "long", timeZone: businessTimeZone() }).format(at);
}

/** An initialism by how its first letter sounds ("an SOW"), a word by its first letter. */
function article(word: string): "a" | "an" {
  return /^[A-Z]{2,}$/.test(word) ? (/^[AEFHILMNORSX]/.test(word) ? "an" : "a") : /^[aeiou]/i.test(word) ? "an" : "a";
}

function people(names: string[] | undefined): string | null {
  const list = (names ?? []).filter(Boolean);
  if (list.length === 0) return null;
  if (list.length <= 2) return list.join(" and ");
  return `${list.slice(0, 2).join(", ")} and ${list.length - 2} other${list.length === 3 ? "" : "s"}`;
}

function signedSentence(evidence: ProposalEvidence): string {
  const who = people(evidence.signers);
  const when = day(evidence.signedAt);
  if (who && when) return `Signed by ${who} on ${when}.`;
  if (who) return `Signed by ${who}.`;
  if (when) return `Signed on ${when}.`;
  return "Signed in Corsac.";
}

/**
 * One place for the banner, the push, the task and the timeline. Names, a deal title and a date only:
 * nothing that should not appear on a lock screen.
 */
function proposalCopy(input: {
  dealTitle: string;
  toStage: string;
  /** The proposed stage is the won one: asked by the stage, never its name. */
  toWon: boolean;
  /** Its kind's own name (`closingPaperName`). */
  paper: string;
  evidence: ProposalEvidence;
  /** The stage the deal is still at, when that is below the proposal's floor. */
  early: string | null;
  /** The deal was already marked lost when the signature came back. */
  lost?: boolean;
}) {
  const signed = signedSentence(input.evidence);
  const ask = input.toWon ? "Mark the opportunity won?" : `Move it to ${input.toStage}?`;
  const paper = input.paper;
  if (input.lost) {
    return {
      pushTitle: `${input.dealTitle}: ${thePaper(paper)} came back signed`,
      pushBody: `${signed.slice(0, -1)}, but the opportunity is marked lost.`,
      task: `${input.dealTitle}: ${thePaper(paper)} came back signed on an opportunity marked lost; reopen it?`,
      line: `${thePaperFirst(paper)} came back signed after the opportunity was marked lost`,
      lineBody: `${signed} Reopen the opportunity and the proposal to mark it won is waiting on it.`,
    };
  }
  return {
    pushTitle: `${input.dealTitle}: ${thePaper(paper)} came back signed`,
    pushBody: input.early ? `${signed.slice(0, -1)}, but the deal is still at ${input.early}.` : `${signed} ${ask}`,
    task: input.early
      ? `${input.dealTitle}: ${thePaper(paper)} came back signed at ${input.early}; check the stage`
      : `Confirm the win (${input.dealTitle}): ${thePaper(paper)} came back signed`,
    line: input.early
      ? `${thePaperFirst(paper)} came back signed while the deal is at ${input.early}`
      : `${thePaperFirst(paper)} came back signed; proposed: ${input.toStage}`,
    lineBody: input.early
      ? `${signed} Nothing is proposed until the deal reaches the stage ${thePaper(paper)} belongs to; it is surfaced here, not acted on.`
      : `${signed} Confirm on this deal to make the move; nothing changes until a person does.`,
  };
}

/**
 * Added to the move's own refusals: the deal is closed, the stage is gone, or the deal has not reached the
 * stage the proposal rests on.
 */
function ownRefusal(deal: Deal, current: Stage | undefined, to: Stage | undefined, floor: Stage | undefined, paper: string): string | null {
  if (deal.status !== "open") return "This opportunity is already closed.";
  if (!current || !to) return "That stage no longer exists.";
  if (floor && current.position < floor.position) {
    return `The deal is still at ${current.name}. Move it on to ${floor.name} first: ${article(paper)} ${paper} signed this early is worth a look before it is worth a win.`;
  }
  return null;
}

function blocker(deal: Deal, current: Stage | undefined, to: Stage | undefined, floor: Stage | undefined, paper: string): string | null {
  const own = ownRefusal(deal, current, to, floor, paper);
  if (own || !current || !to) return own;
  const move = canTransition(current, to);
  if (!move.ok) return move.reason;
  // The start date is the dialog's to fill; every other guard is the service's.
  if (to.isWon) return wonRefusal({ ...deal, agreedStartAt: deal.agreedStartAt ?? new Date(0) }, to.needsCompany);
  return null;
}

async function stagesOf(db: DbOrTx, pipelineId: string): Promise<Stage[]> {
  return db.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId));
}

/** Locked for the rest of the transaction: a proposal and a hand move of the same deal must not interleave. */
async function lockDeal(tx: DbOrTx, dealId: string): Promise<Deal | null> {
  const [deal] = await tx.select().from(deals).where(eq(deals.id, dealId)).for("update").limit(1);
  return deal ?? null;
}

/**
 * Null when nothing was proposed: the deal is won already, the stage is not in its pipeline, it is already
 * there, or this stage was proposed before. A deal marked lost still gets one: a signed closing paper on
 * it needs a person, and the proposal shows once somebody reopens the deal.
 */
export async function proposeStage(
  tx: DbOrTx,
  input: { dealId: string; toStageSlug: string; minStageSlug?: string; ruleId: string | null; evidence: ProposalEvidence },
  now = new Date(),
): Promise<string | null> {
  const deal = await lockDeal(tx, input.dealId);
  if (!deal || deal.status === "won") return null;
  const lost = deal.status === "lost";
  const stages = await stagesOf(tx, deal.pipelineId);
  const to = stages.find((s) => s.slug === input.toStageSlug);
  if (!to || to.id === deal.stageId) return null;
  const floor = input.minStageSlug ? stages.find((s) => s.slug === input.minStageSlug) : undefined;

  const id = newId("sprp");
  const [row] = await tx
    .insert(stageProposals)
    .values({
      id,
      dealId: deal.id,
      toStageId: to.id,
      minStageId: floor?.id ?? null,
      ruleId: input.ruleId,
      evidence: input.evidence,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: stageProposals.id });
  if (!row) return null;

  const current = stages.find((s) => s.id === deal.stageId);
  const early = !lost && floor && current && current.position < floor.position ? current.name : null;
  const copy = proposalCopy({ dealTitle: deal.title, toStage: to.name, toWon: to.isWon, paper: await closingPaperName(tx, deal.id), evidence: input.evidence, early, lost });

  // The banner is for whoever is looking; the task is for whoever is not.
  const taskId = await createTask(tx, {
    title: copy.task,
    dealId: deal.id,
    contactId: deal.contactId,
    ownerId: deal.ownerId,
    dueAt: firstResponseDueAt(now),
  });
  await tx.update(stageProposals).set({ taskId }).where(eq(stageProposals.id, id));
  await recordActivity(tx, {
    kind: "system",
    subjectType: "deal",
    subjectId: deal.id,
    contactId: deal.contactId,
    dealId: deal.id,
    title: copy.line,
    body: copy.lineBody,
    occurredAt: now,
    payload: { proposalId: id, corsacDocumentId: input.evidence.documentId ?? null },
  });
  // The push waits for working hours: nobody needs to be woken to be told a contract is signed.
  await enqueueJob(
    tx,
    "stage_proposal.push",
    { proposalId: id },
    { idempotencyKey: `stage-proposal-push:${id}`, runAt: nextSendWindow(now) },
  );
  return id;
}

/**
 * Checked again when it is sent: a decided proposal or a closed deal rings nobody. Goes to the deal's
 * owner, or every active admin when it has none (`dealTarget`), never the person named for document views.
 */
export async function sendProposalPush(db: DbOrTx, proposalId: string): Promise<"sent" | "resolved" | "no_one"> {
  const [p] = await db.select().from(stageProposals).where(eq(stageProposals.id, proposalId)).limit(1);
  if (!p || p.resolvedAt) return "resolved";
  const deal = await getDeal(db, p.dealId);
  if (!deal || deal.status === "won") return "resolved";
  const lost = deal.status === "lost";
  const stages = await stagesOf(db, deal.pipelineId);
  const to = stages.find((s) => s.id === p.toStageId);
  const current = stages.find((s) => s.id === deal.stageId);
  const floor = stages.find((s) => s.id === p.minStageId);
  const early = !lost && floor && current && current.position < floor.position ? current.name : null;
  const copy = proposalCopy({ dealTitle: deal.title, toStage: to?.name ?? "the proposed stage", toWon: Boolean(to?.isWon), paper: await closingPaperName(db, deal.id), evidence: p.evidence, early, lost });
  const targets = await dealTarget(db, deal.id);
  if (targets.length === 0) return "no_one";
  await notifyUsers(db, targets, {
    title: copy.pushTitle,
    body: copy.pushBody,
    url: `/deals/${deal.id}`,
    tag: `stage-proposal:${p.id}`,
  });
  return "sent";
}

interface OpenProposal {
  proposal: StageProposal;
  toStageName: string;
  toWon: boolean;
  paper: string;
  /** null when it may be pressed. */
  blocked: string | null;
  headline: string;
}

/** The one undecided proposal, and whether it can be confirmed. */
export async function openProposalForDeal(db: DbOrTx, dealId: string): Promise<OpenProposal | null> {
  const [p] = await db
    .select()
    .from(stageProposals)
    .where(and(eq(stageProposals.dealId, dealId), isNull(stageProposals.resolvedAt)))
    .orderBy(desc(stageProposals.createdAt))
    .limit(1);
  if (!p) return null;
  const deal = await getDeal(db, dealId);
  if (!deal || deal.status !== "open") return null;
  const stages = await stagesOf(db, deal.pipelineId);
  const to = stages.find((s) => s.id === p.toStageId);
  const current = stages.find((s) => s.id === deal.stageId);
  const floor = stages.find((s) => s.id === p.minStageId);
  const paper = await closingPaperName(db, deal.id);
  return {
    proposal: p,
    toStageName: to?.name ?? "the proposed stage",
    toWon: Boolean(to?.isWon),
    paper,
    blocked: blocker(deal, current, to, floor, paper),
    headline: signedSentence(p.evidence),
  };
}

class ConfirmRefused extends Error {}

async function lockOpen(tx: DbOrTx, proposalId: string): Promise<StageProposal | Refusal> {
  const [p] = await tx.select().from(stageProposals).where(eq(stageProposals.id, proposalId)).for("update").limit(1);
  if (!p) return { ok: false, error: "That proposal no longer exists." };
  if (p.resolvedAt) {
    return {
      ok: false,
      error: p.resolution === "dismissed" ? "That proposal was dismissed." : "That proposal has already been decided.",
    };
  }
  return p;
}

/** An agent is asked nothing, sends neither, and is told of the other figure after. */
interface WinAnswers {
  /** `keep`, or the quote's figure as the person read it (`quoteFigure`). Empty when they were not asked. */
  quoteValue?: string;
  /** YYYY-MM-DD: when it comes up for renewal. */
  renewsOn?: string | null;
}

/**
 * Sets the agreed start date if one was given and moves through `moveDealStage`; both happen or neither.
 * `moveDealStage` itself marks the proposal confirmed and completes its task.
 */
export async function confirmProposal(
  tx: DbOrTx,
  input: {
    proposalId: string;
    agreedStartAt: Date | null;
    actorUserId: string;
    /** Emptied on purpose ("none agreed"); only an instance with no Pulse sends it. */
    clearStartDate?: boolean;
  } & WinAnswers,
): Promise<{ ok: true; dealId: string; won: boolean } | Refusal> {
  // Deal first, then proposal, the order a hand move takes them in, so a Confirm and a board drag queue
  // rather than deadlock.
  const [ref] = await tx.select({ dealId: stageProposals.dealId }).from(stageProposals).where(eq(stageProposals.id, input.proposalId)).limit(1);
  if (!ref) return { ok: false, error: "That proposal no longer exists." };
  const deal = await lockDeal(tx, ref.dealId);
  if (!deal) return { ok: false, error: "This opportunity no longer exists." };
  const p = await lockOpen(tx, input.proposalId);
  if ("ok" in p) return p;
  const stages = await stagesOf(tx, deal.pipelineId);
  const current = stages.find((s) => s.id === deal.stageId);
  const to = stages.find((s) => s.id === p.toStageId);
  const floor = stages.find((s) => s.id === p.minStageId);
  // Only the refusals this module adds are checked here; the move's own come from the move below, so they
  // read as on the stage buttons.
  const paper = await closingPaperName(tx, deal.id);
  const own = ownRefusal(deal, current, to, floor, paper);
  if (own) return { ok: false, error: own };
  if (input.agreedStartAt && Number.isNaN(input.agreedStartAt.getTime())) {
    return { ok: false, error: "That is not a date." };
  }
  const quote = to?.isWon && input.quoteValue !== undefined && input.quoteValue !== "keep" ? await readQuoteBesideValue(tx, deal.id) : null;
  // Only the figure the person read is ever taken: a quote or a value changed since is asked about again.
  if (quote && input.quoteValue !== quoteFigure(quote)) {
    return { ok: false, error: `Quote ${quote.quoteNo} says another figure than this page showed. Reload the page and choose which value it is won at.` };
  }
  try {
    await tx.transaction(async (sp) => {
      if (input.agreedStartAt && input.agreedStartAt.getTime() !== deal.agreedStartAt?.getTime()) {
        await updateDeal(sp, deal.id, { agreedStartAt: input.agreedStartAt.toISOString() }, input.actorUserId);
      } else if (input.clearStartDate && deal.agreedStartAt) {
        // Inside the savepoint with the move, so a refused win keeps the date too.
        await updateDeal(sp, deal.id, { agreedStartAt: null }, input.actorUserId);
      }
      // Before the move, so the win is recorded at the figure the person chose.
      if (quote) await takeQuoteValue(sp, deal.id, quote, input.actorUserId);
      if (to?.isWon && input.renewsOn) await updateDeal(sp, deal.id, { renewsOn: input.renewsOn }, input.actorUserId);
      const moved = await moveDealStage(sp, {
        dealId: deal.id,
        toStageId: p.toStageId,
        actorUserId: input.actorUserId,
        reason: `Confirmed from the signed ${paper}`,
      });
      if (!moved.ok) throw new ConfirmRefused(moved.error);
    });
  } catch (err) {
    if (err instanceof ConfirmRefused) return { ok: false, error: err.message };
    throw err;
  }
  return { ok: true, dealId: deal.id, won: Boolean(to?.isWon) };
}

/** The deal is untouched and the proposal is never made again. */
async function dismissProposal(
  tx: DbOrTx,
  input: { proposalId: string; actorUserId: string },
  now = new Date(),
): Promise<{ ok: true; dealId: string } | Refusal> {
  const p = await lockOpen(tx, input.proposalId);
  if ("ok" in p) return p;
  await tx
    .update(stageProposals)
    .set({ resolvedAt: now, resolution: "dismissed", resolvedBy: input.actorUserId })
    .where(eq(stageProposals.id, p.id));
  if (p.taskId) {
    await tx.update(tasks).set({ completedAt: now }).where(and(eq(tasks.id, p.taskId), and(isNull(tasks.completedAt),isNull(tasks.dismissedAt))));
  }
  const [deal] = await tx.select({ contactId: deals.contactId }).from(deals).where(eq(deals.id, p.dealId)).limit(1);
  await recordActivity(tx, {
    kind: "system",
    subjectType: "deal",
    subjectId: p.dealId,
    contactId: deal?.contactId ?? null,
    dealId: p.dealId,
    actorUserId: input.actorUserId,
    title: `Proposal dismissed: the signed ${await closingPaperName(tx, p.dealId)} stays on the record`,
    occurredAt: now,
    payload: { proposalId: p.id },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "deal.proposal_dismissed",
    entityType: "deal",
    entityId: p.dealId,
    after: { proposalId: p.id, toStageId: p.toStageId },
  });
  return { ok: true, dealId: p.dealId };
}

export interface StageProposalRow {
  id: string;
  dealId: string;
  dealTitle: string;
  toStage: string;
  evidence: ProposalEvidence;
  createdAt: Date;
  status: "open" | ProposalResolution;
  resolvedAt: Date | null;
  resolvedBy: string | null;
}

export async function listStageProposals(
  db: DbOrTx,
  input: { dealId?: string; status?: "open" | ProposalResolution; limit?: number; offset?: number } = {},
): Promise<StageProposalRow[]> {
  const where: SQL[] = [];
  if (input.dealId) where.push(eq(stageProposals.dealId, input.dealId));
  if (input.status === "open") where.push(isNull(stageProposals.resolvedAt));
  else if (input.status) where.push(eq(stageProposals.resolution, input.status));
  const rows = await db
    .select({
      p: stageProposals,
      dealTitle: deals.title,
      toStage: pipelineStages.name,
      resolvedBy: users.name,
    })
    .from(stageProposals)
    .innerJoin(deals, eq(deals.id, stageProposals.dealId))
    .innerJoin(pipelineStages, eq(pipelineStages.id, stageProposals.toStageId))
    .leftJoin(users, eq(users.id, stageProposals.resolvedBy))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(stageProposals.createdAt), desc(stageProposals.id))
    .limit(Math.min(Math.max(input.limit ?? 50, 1), 200))
    .offset(Math.max(input.offset ?? 0, 0));
  return rows.map((r) => ({
    id: r.p.id,
    dealId: r.p.dealId,
    dealTitle: r.dealTitle,
    toStage: r.toStage,
    evidence: r.p.evidence,
    createdAt: r.p.createdAt,
    status: r.p.resolution ?? "open",
    resolvedAt: r.p.resolvedAt,
    resolvedBy: r.resolvedBy ?? null,
  }));
}

/**
 * The "Signed" line the suite's event wrote, which `/api/documents/<activity>` fetches under Corsac's own
 * rules. The nightly sync writes no such line, so there may be none.
 */
export async function signedActivityFor(db: DbOrTx, dealId: string, documentId: string | undefined): Promise<string | null> {
  if (!documentId) return null;
  const [hit] = await db
    .select({ id: activities.id })
    .from(activities)
    .where(
      and(
        eq(activities.dealId, dealId),
        eq(activities.kind, "system"),
        dsql`${activities.payload}->>'corsacDocumentId' = ${documentId}`,
        dsql`jsonb_typeof(${activities.payload}->'sealed') = 'object'`,
      ),
    )
    .orderBy(desc(activities.occurredAt))
    .limit(1);
  return hit?.id ?? null;
}

/**
 * 09:00 on that day in the business time zone. The same day as the one stored keeps the stored instant.
 * 09:00, because Pulse takes its start date from the instant's UTC day: right for business zones from
 * UTC-15 to UTC+9 only.
 */
function startDateInstant(existing: Date | null, date: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (existing && businessDateString(existing) === date) return existing;
  const at = businessWallClock(date, "09:00");
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * A date-only start day; without one a confirm uses the deal's date, and with Pulse configured the move
 * refuses when there is none.
 */
export async function resolveProposal(
  tx: DbOrTx,
  input: {
    proposalId: string;
    decision: "confirm" | "dismiss";
    /** Null is "none agreed", on an instance with no Pulse. */
    agreedStartDate?: string | null;
    actorUserId: string;
  } & WinAnswers,
): Promise<{ ok: true; dealId: string; won?: boolean } | Refusal> {
  if (input.decision === "dismiss") return dismissProposal(tx, input);
  const [p] = await tx.select({ dealId: stageProposals.dealId }).from(stageProposals).where(eq(stageProposals.id, input.proposalId)).limit(1);
  if (!p) return { ok: false, error: "That proposal no longer exists." };
  const deal = await getDeal(tx, p.dealId);
  let agreedStartAt = deal?.agreedStartAt ?? null;
  // The dialog arrives filled with the deal's own date, so emptying it means "none", not "keep". Only where
  // nothing requires a date.
  const clearStartDate = input.agreedStartDate === null && !features.pulseHandoff();
  if (clearStartDate) agreedStartAt = null;
  else if (input.agreedStartDate) {
    agreedStartAt = startDateInstant(agreedStartAt, input.agreedStartDate);
    if (!agreedStartAt) return { ok: false, error: "agreedStartDate is not a date (YYYY-MM-DD)." };
  }
  return confirmProposal(tx, { proposalId: input.proposalId, agreedStartAt, actorUserId: input.actorUserId, clearStartDate, quoteValue: input.quoteValue, renewsOn: input.renewsOn });
}
