import { STAGE_KEY } from "./stage-roles";

/**
 * Where the discovery stages are worked (Bastian, point 9): a lead at
 * Discovery booked or Discovery sat sits on the Opportunities board, as its
 * first columns, and not in the Leads bucket, which is only for qualifying
 * or disqualifying quickly. The record model is unchanged: the person stays a
 * lead through both stages and becomes an opportunity when converted.
 * Which stages those are is a tick on the stage, "Worked on the Opportunities
 * board" (PROC-14, DEAL-06; migration 0196 ticks the two meeting stages on a
 * running instance): `LeadStage.onBoard`. Client-safe: no database here.
 */
export type DiscoveryStage = string;

/** The stages worked on the board, in the strip's order. */
export function boardStages(stages: ReadonlyArray<{ key: string; active: boolean; onBoard: boolean }>): string[] {
  return stages.filter((s) => s.active && s.onBoard).map((s) => s.key);
}

/**
 * What dropping a board lead card somewhere on the board does:
 * - `sat`: onto the meeting-held stage, the lead's own move with the day it happened;
 * - `move`: onto another lead column, the lead's own move (a step back asks whether the earlier move was a mistake);
 * - `convert`: a stage a lead converts from onto an open opportunity stage, the convert dialog;
 * - `satFirst`: any other onto an opportunity stage, refused: the lead converts only from the stages that
 *   convert (`convertsAt`, "Can convert from here"; the meeting-held stage alone unless given);
 * - null: nothing (its own column, or Won and Lost, which a lead never reaches straight).
 */
export type DiscoveryDrop = "sat" | "move" | "convert" | "satFirst" | null;

export function discoveryDrop(
  from: DiscoveryStage,
  to: DiscoveryStage | { isWon: boolean; isLost: boolean },
  convertsAt: readonly string[] = [STAGE_KEY.meeting_held],
): DiscoveryDrop {
  if (typeof to === "string") return to === from ? null : to === STAGE_KEY.meeting_held ? "sat" : "move";
  if (to.isWon || to.isLost) return null;
  return convertsAt.includes(from) ? "convert" : "satFirst";
}

/** The lead page with its convert dialog open: the one way to an opportunity, from the board too. */
export function convertHref(leadId: string): string {
  return `/leads/${leadId}?convert=1`;
}
