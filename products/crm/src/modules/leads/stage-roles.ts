/**
 * What each lead stage is for (the configuration plan, Decision 1).
 * The stages are rows of an ordered list (`option_list_items`, list
 * `lead_stage`, migration 0143) that an admin renames and reorders; a rule
 * asks a stage's role, never its words. The roles are the lead stage's entry
 * in `OPTION_ROLES` (`modules/settings/option-roles.ts`), the one registry of
 * which list takes which role; this file is what each role means.
 *
 * Client-safe: no database here, so a form can import it.
 */
import { LEAD_STAGE_ROLES } from "@/modules/settings/option-roles";

export { LEAD_STAGE_ROLES };
export type LeadStageRole = (typeof LEAD_STAGE_ROLES)[number];

export const isLeadStageRole = (value: unknown): value is LeadStageRole =>
  typeof value === "string" && (LEAD_STAGE_ROLES as readonly string[]).includes(value);

/**
 * The key each role is stored under. A key never changes (audit rows and
 * reports hold it, and no migration can reach the audit JSON), and a role
 * never moves to another stage, so this is a lookup rather than a query:
 * migration 0143 wrote these pairs, and `tests/integration/lead-stage-list`
 * holds the rows to them.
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

/** The eight stages every instance ships with, by key, in the shipped order. */
export const SHIPPED_STAGE_KEYS: readonly string[] = LEAD_STAGE_ROLES.map((role) => STAGE_KEY[role]);

/** The keys of the stages a lead never works from: ended or parked (`OFF_LADDER_ROLES`). */
export const OFF_LADDER_KEYS: readonly string[] = [STAGE_KEY.converted, STAGE_KEY.parked, STAGE_KEY.disqualified];

/**
 * Roles a lead never works from: it has ended or is parked. They stay off the
 * ladder wherever they sit on the strip, so a move into or out of one never
 * asks "is this a step back?".
 */
const OFF_LADDER_ROLES: ReadonlySet<LeadStageRole> = new Set(["converted", "parked", "disqualified"]);

/** One lead stage as the strip, the filter and `list_lead_stages` read it. */
export interface LeadStage {
  key: string;
  label: string;
  role: LeadStageRole | null;
  /** 1-based place among the active stages; null once archived. */
  position: number | null;
  active: boolean;
  /** On the pipeline side of the outreach line. */
  pipeline: boolean;
  /** A lead converts to an opportunity from here. */
  converts: boolean;
  /** Worked on the Opportunities board (PROC-14): its leads are the board's first columns, not the Leads bucket's. */
  onBoard: boolean;
  /** How many leads stand at it, where a page counted them: archiving asks where they go. */
  held?: number;
}

/**
 * The working ladder, in the list's order: every active stage a lead is
 * worked through, which is everything but the ended and parked ones. Its
 * order is what "skip ahead or go back?" reads, so moving a stage on the
 * strip moves it on the ladder too.
 */
export function ladderOf(stages: readonly LeadStage[]): string[] {
  return stages.filter((s) => s.active && !(s.role && OFF_LADDER_ROLES.has(s.role))).map((s) => s.key);
}

/**
 * The one key an audit row can hold that is no stage today: `discovery`,
 * which migration 0092 split into the meeting-booked and meeting-held stages.
 * A row from before it reads as a booked meeting, wherever history is replayed.
 */
export const LEGACY_DISCOVERY_KEY = "discovery";

/**
 * Why a stage can't be archived (Corwin): a feature depends on its role.
 * Attempted, reached and parked can go, as can a stage an admin added; the
 * automatic moves then skip an archived one. The reason is the one line the
 * lock beside the stage reads, in "Edit list…" and on its ⋯, and the end of
 * the refusal `set_lead_stage` gives.
 */
const LOCK_REASONS: Partial<Record<LeadStageRole, string>> = {
  start: "every new lead lands here",
  meeting_booked: "the Meetings box and show rate count it; rename it instead",
  meeting_held: "the Meetings box and show rate count it; rename it instead",
  converted: "converting and disqualifying write it",
  disqualified: "converting and disqualifying write it",
};

/** The one-line reason a stage with this role stays, or null when it can be archived. */
export function stageLockReason(role: LeadStageRole | null): string | null {
  return (role && LOCK_REASONS[role]) ?? null;
}
