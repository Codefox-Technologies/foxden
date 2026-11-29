import type { LeadProgressStage } from "./progression-sql";
import type { LeadInventoryDimension, LeadInventoryGroup } from "./inventory";
import { STAGE_KEY } from "./stage-roles";
export interface LeadProgressGroup extends LeadInventoryGroup { reached: LeadProgressStage[] }

const matches = (group: LeadProgressGroup, filters: Record<string, string>, omit?: string) =>
  ["stage","source","region"].every((key) => key === omit || !filters[key] || (key === "stage" ? group.reached.includes(filters[key] as LeadProgressStage) : group[key as LeadInventoryDimension] === filters[key]));
export const progressionTotal = (groups: LeadProgressGroup[], filters: Record<string,string>) => groups.reduce((n,g) => n + (matches(g,filters) ? g.count : 0),0);
export function progressionBreakdown(groups: LeadProgressGroup[], filters: Record<string,string>, dimension: LeadInventoryDimension) {
  const counts = new Map<string,number>();
  for(const group of groups) if(matches(group,filters,dimension)) {
    for(const key of dimension === "stage" ? group.reached : [group[dimension]]) counts.set(key,(counts.get(key)??0)+group.count);
  }
  return counts;
}

/**
 * Where the leads that reached a stage are now, so a Leads to date number adds
 * up on screen (Bastian: "where do the other 4 come from to get 24
 * discovery booked total?"). Each lead lands in exactly one part: here now;
 * went further (reached, or stands at, a later step of the working ladder);
 * dropped out (disqualified without going further); a no-show or in nurture;
 * else moved back to an earlier step, or, from a side stage such as
 * Disqualified, back in play.
 */
export const STAGE_PARTS = ["further", "here", "dropped", "no_show", "nurture", "back", "reopened"] as const;
export type StagePart = typeof STAGE_PARTS[number];
export const STAGE_PART_WORDS: Record<StagePart, string> = {
  further: "went further", here: "here now", dropped: "dropped out", no_show: "no-show", nurture: "in nurture", back: "moved back", reopened: "back in play",
};
const LADDER: readonly string[] = [STAGE_KEY.start, STAGE_KEY.attempted, STAGE_KEY.reached, STAGE_KEY.meeting_booked, STAGE_KEY.meeting_held, STAGE_KEY.converted];
export function stagePart(stage: string, now: string, reached: readonly string[]): StagePart {
  if (now === stage) return "here";
  const rank = LADDER.indexOf(stage);
  if (rank >= 0 && [now, ...reached].some((step) => LADDER.indexOf(step) > rank)) return "further";
  if (now === STAGE_KEY.disqualified) return "dropped";
  if (now === "no_show" || now === STAGE_KEY.parked) return now;
  return rank >= 0 ? "back" : "reopened";
}
/** The parts of one stage's number, in order, the empty ones left out; they sum to the stage's count under the same filters. */
export function stageParts(groups: LeadProgressGroup[], filters: Record<string,string>, stage: string): Array<[StagePart, number]> {
  const counts = new Map<StagePart, number>();
  for (const group of groups) if (group.reached.includes(stage as LeadProgressStage) && matches(group, filters, "stage")) {
    const part = stagePart(stage, group.stage, group.reached);
    counts.set(part, (counts.get(part) ?? 0) + group.count);
  }
  return STAGE_PARTS.flatMap((part) => counts.has(part) ? [[part, counts.get(part)!] as [StagePart, number]] : []);
}
