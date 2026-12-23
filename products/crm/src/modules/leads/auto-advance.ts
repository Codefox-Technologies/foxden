import { eq, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { leads } from "@/db/schema";
import { advanceLeadStatus, isWorkingStage, LEAD_WORKING_STAGES, type Lead, type LeadMoveEvidence } from "./service";
import { STAGE_KEY, ladderOf } from "./stage-roles";
import { leadStages } from "@/modules/settings/option-lists";

/**
 * For background moves, narrower than `advanceLeadStatus`: forward only, so a second booking or a call
 * never un-counts a meeting that sat; never out of converted, disqualified or Nurture, which are a
 * person's decisions; and never an error, because a throw inside the ten-minute sync would fail the tick
 * for every other rep. Each rung has its own evidence: meetings prove the two discovery rungs
 * (`meeting-moves.ts`), outreach the two before them (`outreach.ts`).
 */

export const AUTO_RUNGS = [STAGE_KEY.meeting_booked, STAGE_KEY.meeting_held] as const;
export type AutoRung = (typeof AUTO_RUNGS)[number];

export const OUTREACH_RUNGS = [STAGE_KEY.attempted, STAGE_KEY.reached] as const;
export type OutreachRung = (typeof OUTREACH_RUNGS)[number];

/** Every value but `advanced` is a no-op, never an error. */
export type AutoAdvanceOutcome =
  | "advanced"
  | "already_there"
  | "never_back"
  | "terminal"
  | "no_lead"
  | "archived"
  // Outreach moving stages is switched off (its rule).
  | "off";

/**
 * The rung while it is on the ladder. An archived one hands its evidence to the next outreach rung still
 * on it, else to the one before. Never to a meeting stage, which only a meeting proves, nor to a stage an
 * admin added. Null when both outreach rungs are archived.
 */
export function activeRung(rung: OutreachRung, ladder: readonly string[]): OutreachRung | null {
  if (ladder.includes(rung)) return rung;
  const at = OUTREACH_RUNGS.indexOf(rung);
  const later = OUTREACH_RUNGS.slice(at + 1).find((r) => ladder.includes(r));
  return later ?? OUTREACH_RUNGS.slice(0, at).reverse().find((r) => ladder.includes(r)) ?? null;
}

/**
 * Pure. `ladder` is the working ladder in the lead stage list's order; a stage off it is -1, below every
 * rung.
 */
export function autoAdvanceVerdict(
  from: Lead["status"],
  to: AutoRung | OutreachRung,
  ladder: readonly string[] = LEAD_WORKING_STAGES,
): Exclude<AutoAdvanceOutcome, "no_lead"> {
  if (!isWorkingStage(from)) return "terminal";
  if (from === to) return "already_there";
  return ladder.indexOf(to) > ladder.indexOf(from) ? "advanced" : "never_back";
}

interface AutoAdvanceInput {
  leadId: string;
  to: AutoRung | OutreachRung;
  /**
   * The rep whose calendar the meeting came from, or its organiser resolved to a user; null when that is
   * nobody. Never a stand-in.
   */
  actorUserId: string | null;
  /** The sentence the lead's timeline shows, and what caused the move. */
  because: { title: string; source: string; payload?: Record<string, unknown> };
  /** When it really happened and what proves it, for the milestone log. */
  evidence?: LeadMoveEvidence;
}

/**
 * Returns why; never throws for a lead it may not touch. Takes the row lock before reading the status:
 * otherwise a lead converted in between would make `advanceLeadStatus` throw.
 */
export async function autoAdvanceLead(
  tx: DbOrTx,
  input: AutoAdvanceInput,
  now = new Date(),
): Promise<AutoAdvanceOutcome> {
  await tx.execute(dsql`SELECT id FROM leads WHERE id = ${input.leadId} FOR UPDATE`);
  const [lead] = await tx
    .select({ status: leads.status })
    .from(leads)
    .where(eq(leads.id, input.leadId))
    .limit(1);
  if (!lead) return "no_lead";

  const ladder = ladderOf(await leadStages(tx));
  // An archived stage is never moved into; outreach picks its rung first (`activeRung`).
  if (!ladder.includes(input.to)) return "archived";
  const verdict = autoAdvanceVerdict(lead.status, input.to, ladder);
  if (verdict !== "advanced") return verdict;

  await advanceLeadStatus(
    tx,
    {
      leadId: input.leadId,
      to: input.to,
      actorUserId: input.actorUserId,
      because: input.because,
      evidence: input.evidence,
    },
    now,
  );
  return "advanced";
}
