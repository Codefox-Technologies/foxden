import { eq, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { leads } from "@/db/schema";
import { advanceLeadStatus, isWorkingStage, LEAD_WORKING_STAGES, type Lead, type LeadMoveEvidence } from "./service";
import { STAGE_KEY, ladderOf } from "./stage-roles";
import { leadStages } from "@/modules/settings/option-lists";

/**
 * The ladder a background job may climb.
 *
 * `advanceLeadStatus` is the right contract for a button: it moves a lead
 * anywhere between working stages, in either direction, and throws when the lead
 * is terminal so the rep sees why nothing happened. A background writer needs a
 * narrower one: forward only, onto a rung its evidence proves, never out of a
 * terminal state and never an error.
 *
 *  - **Never regress.** A second discovery booked after one was held must not
 *    drag the lead back to booked, and a call to a lead at Discovery booked or
 *    later moves it nowhere. That would un-count a meeting that was genuinely
 *    sat, and `discovery_completed_at` is what Meetings Sat reports on.
 *  - **Never resurrect.** A converted or disqualified lead is somebody's
 *    decision, and a lead in Nurture was parked by a person: calls and emails
 *    never move it out. A thrown error inside the ten-minute sync would fail the
 *    tick for every other rep, so this checks before it calls and no-ops silently.
 *  - **Each rung has its own evidence** (Bastian's PRD of 5 October, section 3).
 *    A meeting proves `discovery_booked` or `discovery_completed`
 *    (`meeting-moves.ts`). Outreach proves the two rungs before them
 *    (`outreach.ts`): an outbound call with any outcome but wrong_number, an
 *    email sent from Fennec or picked up by the Gmail sync from the rep's own
 *    mailbox, or a LinkedIn message logged with Log outreach moves a lead to
 *    `outreach_attempted`; a connected call once its connected status is final,
 *    an email from the person's own address that is not an automatic reply, or
 *    a LinkedIn reply logged with Log reply moves it to `contacted`.
 */

/** The only two rungs evidence of a meeting may set. */
export const AUTO_RUNGS = [STAGE_KEY.meeting_booked, STAGE_KEY.meeting_held] as const;
export type AutoRung = (typeof AUTO_RUNGS)[number];

/** The only two rungs evidence of outreach may set. */
export const OUTREACH_RUNGS = [STAGE_KEY.attempted, STAGE_KEY.reached] as const;
export type OutreachRung = (typeof OUTREACH_RUNGS)[number];

/**
 * What happened, for the caller's log. Every value but `advanced` is a no-op —
 * none of them is an error, and none of them should be reported as one.
 */
export type AutoAdvanceOutcome =
  | "advanced"
  | "already_there"
  | "never_back"
  | "terminal"
  | "no_lead"
  | "archived"
  // Outreach moving stages is switched off (its rule, PROC-12; migration 0176).
  | "off";

/**
 * The stage outreach evidence for `rung` moves a lead to (Corwin): the
 * rung while it is on the ladder. An archived one hands its evidence to the
 * next outreach rung still on it, else to the one before (a reply proves an
 * attempt too). Never to a meeting stage, which only a meeting proves, nor to
 * a stage an admin added, which nothing automatic moves a lead into. Null
 * when both outreach rungs are archived: outreach then moves nothing.
 */
export function activeRung(rung: OutreachRung, ladder: readonly string[]): OutreachRung | null {
  if (ladder.includes(rung)) return rung;
  const at = OUTREACH_RUNGS.indexOf(rung);
  const later = OUTREACH_RUNGS.slice(at + 1).find((r) => ladder.includes(r));
  return later ?? OUTREACH_RUNGS.slice(0, at).reverse().find((r) => ladder.includes(r)) ?? null;
}

/**
 * Whether evidence may move a lead that is sitting at `from` to `to`. Pure:
 * this is the whole of C-3's table and the outreach rungs beside it, unit-tested
 * cell by cell without a database. `ladder` is the working ladder in the lead
 * stage list's order, so a stage an admin added after the reached one
 * is never moved back from by a call; off it is -1, below every rung.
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
   * The rep the move is honestly attributable to — whose calendar the meeting
   * came from, or the meeting's organiser resolved to a user — and null when it
   * resolves to nobody. Never a stand-in: naming a rep who had nothing to do
   * with the meeting is worse than naming no one.
   */
  actorUserId: string | null;
  /** The sentence the lead's timeline shows, and what caused the move. */
  because: { title: string; source: string; payload?: Record<string, unknown> };
  /** When it really happened and what proves it, for the milestone log (`advanceLeadStatus`). */
  evidence?: LeadMoveEvidence;
}

/**
 * Move a lead on evidence, or don't. Returns why; never throws for a lead in a
 * state it may not touch.
 *
 * Takes the row lock BEFORE reading the status, because `advanceLeadStatus`
 * re-reads under its own lock: without this, a lead that converted between the
 * read and the call would reach `advanceLeadStatus` and throw out of the tick.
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
