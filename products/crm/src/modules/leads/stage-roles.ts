/**
 * Client-safe: no database here. What each role in `OPTION_ROLES` (`modules/settings/option-roles.ts`)
 * means for a lead stage. A rule asks a stage's role, never its words.
 */
import { LEAD_STAGE_ROLES } from "@/modules/settings/option-roles";

export type LeadStageRole = (typeof LEAD_STAGE_ROLES)[number];

export const isLeadStageRole = (value: unknown): value is LeadStageRole =>
  typeof value === "string" && (LEAD_STAGE_ROLES as readonly string[]).includes(value);

/**
 * A key never changes and a role never moves to another stage, so this is a lookup: migration 0143 wrote
 * these pairs.
 */
export const STAGE_KEY = {
  start: "new",
  attempted: "outreach_attempted",
  reached: "contacted",
  meeting_booked: "discovery_booked",
  meeting_held: "discovery_completed",
  converted: "converted",
  parked: "nurture",
  disqualified: "disqualified",
} as const satisfies Record<LeadStageRole, string>;

/** In the shipped order. */
export const SHIPPED_STAGE_KEYS: readonly string[] = LEAD_STAGE_ROLES.map((role) => STAGE_KEY[role]);

/** Ended or parked. */
export const OFF_LADDER_KEYS: readonly string[] = [STAGE_KEY.converted, STAGE_KEY.parked, STAGE_KEY.disqualified];

/**
 * Off the ladder wherever they sit on the strip, so a move into or out of one never asks "is this a step
 * back?".
 */
const OFF_LADDER_ROLES: ReadonlySet<LeadStageRole> = new Set(["converted", "parked", "disqualified"]);

export interface LeadStage {
  key: string;
  label: string;
  role: LeadStageRole | null;
  /** 1-based among the active stages; null once archived. */
  position: number | null;
  active: boolean;
  /** On the pipeline side of the outreach line. */
  pipeline: boolean;
  converts: boolean;
  /** Its leads are the Opportunities board's first columns, not the Leads bucket's. */
  onBoard: boolean;
  /** Set where a page counted them: archiving asks where they go. */
  held?: number;
}

/**
 * Every active stage but the ended and parked ones, in the list's order, which is what "skip ahead or go
 * back?" reads.
 */
export function ladderOf(stages: readonly LeadStage[]): string[] {
  return stages.filter((s) => s.active && !(s.role && OFF_LADDER_ROLES.has(s.role))).map((s) => s.key);
}

/**
 * A key older audit rows hold that is no stage today: it reads as a booked meeting wherever history is
 * replayed.
 */
export const LEGACY_DISCOVERY_KEY = "discovery";

/** A feature depends on these roles. Any other stage can go, and the automatic moves then skip it. */
const LOCK_REASONS: Partial<Record<LeadStageRole, string>> = {
  start: "every new lead lands here",
  meeting_booked: "the Meetings box and show rate count it; rename it instead",
  meeting_held: "the Meetings box and show rate count it; rename it instead",
  converted: "converting and disqualifying write it",
  disqualified: "converting and disqualifying write it",
};

/** null when it can be archived. */
export function stageLockReason(role: LeadStageRole | null): string | null {
  return (role && LOCK_REASONS[role]) ?? null;
}
