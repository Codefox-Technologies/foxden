import { STAGE_KEY } from "./stage-roles";

/**
 * Client-safe. A stage ticked "Worked on the Opportunities board" (`LeadStage.onBoard`) puts its leads in
 * the board's first columns and out of the Leads bucket. The person is still a lead until converted.
 */
export type DiscoveryStage = string;

export function boardStages(stages: ReadonlyArray<{ key: string; active: boolean; onBoard: boolean }>): string[] {
  return stages.filter((s) => s.active && s.onBoard).map((s) => s.key);
}

/**
 * `sat`: onto the meeting-held stage, the lead's move with the day it happened. `move`: onto another lead
 * column. `convert`: from a stage that converts onto an open opportunity stage, the convert dialog.
 * `satFirst`: any other onto an opportunity stage, refused. null: its own column, or Won and Lost, which a
 * lead never reaches straight.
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

/** With its convert dialog open: the one way to an opportunity, from the board too. */
export function convertHref(leadId: string): string {
  return `/leads/${leadId}?convert=1`;
}
