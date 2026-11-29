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
import { closingPaperName } from "@/modules/paper/kinds";
import { dateLocale } from "@/common/date-format";

/**
 * Play 18, rung 3: a rule PROPOSES a stage; a person makes the move.
 *
 * The proposal is a row (`stage_proposals`), one per deal per stage, ever — so a
 * redelivered signature, the other path hearing it, a re-run of the rule or a
 * proposal somebody dismissed can never propose it again. The row is what the
 * deal page reads, which is why switching the rule off stops the banner as well
 * as the push: the closing-paper stamp itself is written either way.
 *
 * Confirming is the ordinary `moveDealStage`, every guard included. The one
 * thing the confirmation adds is the field a signature cannot supply and Pulse
 * requires — the agreed start date — asked for on the dialog rather than
 * refused afterwards.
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

/** "an SOW", "an NDA", "a contract": an initialism by how its first letter sounds, a word by its first letter. */
function article(word: string): "a" | "an" {
  return /^[A-Z]{2,}$/.test(word) ? (/^[AEFHILMNORSX]/.test(word) ? "an" : "a") : /^[aeiou]/i.test(word) ? "an" : "a";
}

/** "Matthew Adams", "Matthew Adams and Priya Naidoo", "…, … and 2 others". */
function people(names: string[] | undefined): string | null {
  const list = (names ?? []).filter(Boolean);
  if (list.length === 0) return null;
  if (list.length <= 2) return list.join(" and ");
  return `${list.slice(0, 2).join(", ")} and ${list.length - 2} other${list.length === 3 ? "" : "s"}`;
}

/** The sentence everything else is built from: who signed, and when. */
function signedSentence(evidence: ProposalEvidence): string {
  const who = people(evidence.signers);
  const when = day(evidence.signedAt);
  if (who && when) return `Signed by ${who} on ${when}.`;
  if (who) return `Signed by ${who}.`;
  if (when) return `Signed on ${when}.`;
  return "Signed in Corsac.";
}

/**
 * The words on the banner, the push, the task and the timeline — one place,
 * so they cannot drift apart. Names, a deal title and a date: nothing that
 * should not appear on a lock screen.
 */
export function proposalCopy(input: {
  dealTitle: string;
  toStage: string;
  /** The proposed stage is the won one: asked by the stage, never its name (N1). */
  toWon: boolean;
  /** What the closing paper is called, its kind's own name (`closingPaperName`). */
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
      pushTitle: `${input.dealTitle}: the ${paper} came back signed`,
      pushBody: `${signed.slice(0, -1)}, but the opportunity is marked lost.`,
      task: `${input.dealTitle}: the ${paper} came back signed on an opportunity marked lost; reopen it?`,
      line: `The ${paper} came back signed after the opportunity was marked lost`,
      lineBody: `${signed} Reopen the opportunity and the proposal to mark it won is waiting on it.`,
    };
  }
  return {
    pushTitle: `${input.dealTitle}: the ${paper} came back signed`,
    pushBody: input.early ? `${signed.slice(0, -1)}, but the deal is still at ${input.early}.` : `${signed} ${ask}`,
    task: input.early
      ? `${input.dealTitle}: the ${paper} came back signed at ${input.early}; check the stage`
      : `Confirm the win (${input.dealTitle}): the ${paper} came back signed`,
    line: input.early
      ? `The ${paper} came back signed while the deal is at ${input.early}`
      : `The ${paper} came back signed; proposed: ${input.toStage}`,
    lineBody: input.early
      ? `${signed} Nothing is proposed until the deal reaches the stage the ${paper} belongs to; it is surfaced here, not acted on.`
      : `${signed} Confirm on this deal to make the move; nothing changes until a person does.`,
  };
}

/**
 * The refusals this module adds to the move's own: the deal is closed, the
 * stage is gone, or the deal has not reached the stage the proposal rests on.
 */
function ownRefusal(deal: Deal, current: Stage | undefined, to: Stage | undefined, floor: Stage | undefined, paper: string): string | null {
  if (deal.status !== "open") return "This opportunity is already closed.";
  if (!current || !to) return "That stage no longer exists.";
  if (floor && current.position < floor.position) {
    return `The deal is still at ${current.name}. Move it on to ${floor.name} first: ${article(paper)} ${paper} signed this early is worth a look before it is worth a win.`;
  }
  return null;
}

/** Why this proposal cannot be confirmed right now, in the service's own words. */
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

/** The deal, locked for the rest of the transaction: a proposal and a hand move of the same deal must not interleave. */
async function lockDeal(tx: DbOrTx, dealId: string): Promise<Deal | null> {
  const [deal] = await tx.select().from(deals).where(eq(deals.id, dealId)).for("update").limit(1);
  return deal ?? null;
}

/**
 * The `propose_stage` rule action. Returns the new proposal's id, or null when
 * nothing was proposed — the deal is won already, the stage does not exist in
 * its pipeline, it is already there, or this stage was proposed before.
 *
 * A deal marked LOST still gets one: a signed closing paper on a lost opportunity is the
 * contract that never closes the loop — the client waiting for a kickoff nobody
 * scheduled. The owner is told (task, push, line) and the proposal waits: it
 * shows on the deal the moment somebody reopens it.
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
  // Good news keeps office hours: a client signs whenever suits them — the
  // suite webhook brings it that minute, the backstop sync at 03:30 — and
  // nobody needs to be woken to be told a contract is signed.
  await enqueueJob(
    tx,
    "stage_proposal.push",
    { proposalId: id },
    { idempotencyKey: `stage-proposal-push:${id}`, runAt: nextSendWindow(now) },
  );
  return id;
}

/**
 * The deferred push, re-checked when it is sent: a proposal somebody already
 * confirmed or dismissed, or a deal closed since, rings nobody. Goes to the
 * deal's owner, or every active admin when it has none (the `dealTarget` rule) —
 * never the person named for document views: Bastian's answer covered an
 * opened document, not a signed one.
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
  /** The proposed stage is the won one (N1): the banner asks to mark it won. */
  toWon: boolean;
  /** What the closing paper is called, its kind's own name. */
  paper: string;
  /** Why Confirm is refused right now — null when it may be pressed. */
  blocked: string | null;
  headline: string;
}

/** The deal page's banner: the one undecided proposal, and whether it can be confirmed. */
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

/**
 * Confirm: set the agreed start date if one was given, and make the move —
 * through `moveDealStage`, so every refusal it has is this button's refusal
 * too. Both happen or neither does: a refused move leaves the date as it was.
 * `moveDealStage` itself marks the proposal confirmed and completes its task,
 * the same as when somebody wins the deal by hand.
 */
export async function confirmProposal(
  tx: DbOrTx,
  input: {
    proposalId: string;
    agreedStartAt: Date | null;
    actorUserId: string;
    /** The date was emptied on purpose ("none agreed"); only an instance with no Pulse sends it. */
    clearStartDate?: boolean;
  },
): Promise<{ ok: true; dealId: string; won: boolean } | Refusal> {
  // Deal first, then proposal — the order a hand move takes them in — so a
  // Confirm and a board drag of the same deal queue rather than deadlock.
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
  // Only the refusals this module adds are checked here; the move's own are
  // the move's, below, so they read exactly as they do on the stage buttons.
  const paper = await closingPaperName(tx, deal.id);
  const own = ownRefusal(deal, current, to, floor, paper);
  if (own) return { ok: false, error: own };
  if (input.agreedStartAt && Number.isNaN(input.agreedStartAt.getTime())) {
    return { ok: false, error: "That is not a date." };
  }
  try {
    await tx.transaction(async (sp) => {
      if (input.agreedStartAt && input.agreedStartAt.getTime() !== deal.agreedStartAt?.getTime()) {
        await updateDeal(sp, deal.id, { agreedStartAt: input.agreedStartAt.toISOString() }, input.actorUserId);
      } else if (input.clearStartDate && deal.agreedStartAt) {
        // Inside the savepoint with the move, so a refused win keeps the date too.
        await updateDeal(sp, deal.id, { agreedStartAt: null }, input.actorUserId);
      }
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

/** Not this, not now: the deal is untouched and the proposal is never made again. */
export async function dismissProposal(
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

/** Every proposal, newest first — what `list_stage_proposals` reads. */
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
 * Where the signed PDF is: the "Signed —" line the suite rail wrote carries the
 * sealed artifact, which `/api/documents/<activity>` fetches under Corsac's own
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
 * The start date a person picked, as the instant stored on the deal: 09:00 on
 * that day in the business time zone. The same day as the one already stored
 * keeps the stored instant, whatever time it carries.
 *
 * ponytail: 09:00 local, because Pulse turns the instant into its start date by
 * its UTC calendar day — right for any business zone between UTC−15 and UTC+9;
 * a zone east of that (Tokyo+1, Sydney) wants noon here, or Pulse reading the
 * date in the business zone.
 */
export function startDateInstant(existing: Date | null, date: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (existing && businessDateString(existing) === date) return existing;
  const at = businessWallClock(date, "09:00");
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * Confirm or dismiss by id — the shape MCP's `resolve_stage_proposal` takes. A
 * date-only start day, as the deal page's dialog sends it; without one a
 * confirm uses the date the deal already carries, and with Pulse configured
 * the move refuses when there is none.
 */
export async function resolveProposal(
  tx: DbOrTx,
  input: {
    proposalId: string;
    decision: "confirm" | "dismiss";
    /** Null is "none agreed": the deal page's dialog, emptied, on an instance with no Pulse. */
    agreedStartDate?: string | null;
    actorUserId: string;
  },
): Promise<{ ok: true; dealId: string; won?: boolean } | Refusal> {
  if (input.decision === "dismiss") return dismissProposal(tx, input);
  const [p] = await tx.select({ dealId: stageProposals.dealId }).from(stageProposals).where(eq(stageProposals.id, input.proposalId)).limit(1);
  if (!p) return { ok: false, error: "That proposal no longer exists." };
  const deal = await getDeal(tx, p.dealId);
  let agreedStartAt = deal?.agreedStartAt ?? null;
  // The dialog arrives filled with the deal's own date, so emptying it has to
  // mean "none", not "keep what it had". Only where nothing requires a date.
  const clearStartDate = input.agreedStartDate === null && !features.pulseHandoff();
  if (clearStartDate) agreedStartAt = null;
  else if (input.agreedStartDate) {
    agreedStartAt = startDateInstant(agreedStartAt, input.agreedStartDate);
    if (!agreedStartAt) return { ok: false, error: "agreedStartDate is not a date (YYYY-MM-DD)." };
  }
  return confirmProposal(tx, { proposalId: input.proposalId, agreedStartAt, actorUserId: input.actorUserId, clearStartDate });
}
