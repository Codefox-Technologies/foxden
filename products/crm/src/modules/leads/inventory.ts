import { STAGE_KEY } from "./stage-roles";

/** Mutually exclusive inventory buckets, including confirmed misses awaiting a next meeting. */
export const LEAD_INVENTORY_STAGES = [
  STAGE_KEY.start, STAGE_KEY.attempted, STAGE_KEY.reached, STAGE_KEY.meeting_booked, STAGE_KEY.meeting_held, "no_show",
  STAGE_KEY.parked, STAGE_KEY.converted, STAGE_KEY.disqualified,
] as const;
export type LeadInventoryStage = typeof LEAD_INVENTORY_STAGES[number];
export type LeadInventoryDimension = "stage" | "source" | "region";
export interface LeadInventoryGroup {
  stage: LeadInventoryStage;
  source: string;
  region: string;
  count: number;
}

/** A dimension keeps its alternatives visible while respecting the other filters. */
export function inventoryBreakdown(groups: LeadInventoryGroup[], filters: Record<string, string>, dimension: LeadInventoryDimension) {
  const counts = new Map<string, number>();
  for (const group of groups) {
    if (["stage", "source", "region"].some((key) => key !== dimension && filters[key] && group[key as LeadInventoryDimension] !== filters[key])) continue;
    counts.set(group[dimension], (counts.get(group[dimension]) ?? 0) + group.count);
  }
  return counts;
}
