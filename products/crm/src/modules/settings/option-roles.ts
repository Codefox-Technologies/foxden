import type { ListKind } from "./option-lists";

/**
 * What an option can do that a rule reads, per list (migration
 * 0142), as a stage's role does (`modules/pipelines/roles.ts`): the rule asks
 * the role, never the option's key or name. A list absent here takes none.
 * - decision_topic `cumulative`: every decision on the topic stands together,
 *   rather than the latest replacing the one before (scope items, terms, things
 *   never to say). Without it the latest replaces.
 * - disqualify_reason `reopens` (PROC-11, the configuration plan's Day 6;
 *   migration 0186): a loss about reaching the person, not a decision about
 *   the company, so a lead disqualified with it may be reopened once a way to
 *   the person is found (`reopen_lead`). Without it the lead stays closed.
 * - lead_stage (the configuration plan, Decision 1; migration 0143):
 *   what each lead stage is for, one stage a role, never moved to another
 *   (`modules/leads/stage-roles.ts` reads them).
 * - a pipeline's milestone steps (`milestone_step:<pipelineId>`, the
 *   configuration plan, PROC-08; migration 0170): the step reaching
 *   negotiation, won or lost fills in (`modules/milestones/steps.ts`).
 * - a pipeline's paper kinds (`paper_kind:<pipelineId>`, DEAL-01; migration
 *   0171) `closes`: a document of the kind signed closes the deal
 *   (`modules/deals/sow-signed.ts`).
 * - partner_kind `earns` (Day 4 PR 3, migration 0175): a partner of this kind
 *   introduces business and earns a referral commission; attribution, payouts
 *   and the portal invite ask it, never the kind's key.
 * - call_outcome (Decision 5): what a call with this outcome did. `connected`
 *   and `meeting` are conversations (`meeting` booked one), the two that move
 *   a lead to Contacted and that every connect rate counts; `no_contact` is
 *   nobody picking up, still an outreach attempt; `wrong_number` is not even
 *   an attempt; `do_not_contact` picked up and asked not to be called. An
 *   outcome with no role does nothing automatic.
 * - partner_lead_status: where a partnership lead starts and its two ends,
 *   one status a role, written by migration 0175 and never moved, so no tool
 *   takes them. The statuses without one are the working ones.
 * - outreach_channel `outreach` (PROC-13, Day 8; migration 0194): the channel
 *   counts as outreach on the Overview ("Counts as outreach"). Only the
 *   channels the outreach numbers have records for take it
 *   (`OUTREACH_COUNTED_KEYS`); the setting outreach_channels is its other name.
 * The migrations' CHECK holds the same pairs. Pure (one type import), so the
 * MCP tools and the screens share it.
 */
/** A decision topic's role. */
const TOPIC_ROLES = ["cumulative"] as const;

/** A disqualify reason's role (PROC-11). */
const DISQUALIFY_REASON_ROLES = ["reopens"] as const;

/** A partner kind's role. */
const PARTNER_KIND_ROLES = ["earns"] as const;

/** A call outcome's roles. */
export const CALL_OUTCOME_ROLES = ["connected", "meeting", "no_contact", "wrong_number", "do_not_contact"] as const;
export type CallOutcomeRole = (typeof CALL_OUTCOME_ROLES)[number];

/** An outreach channel's role (PROC-13): counted as outreach. */
const OUTREACH_CHANNEL_ROLES = ["outreach"] as const;

/**
 * The channels that can be counted as outreach, each with the Overview's name
 * for it: the three the outreach numbers have records for (calls, sent emails,
 * LinkedIn messages logged as sent). Any other channel is logged on the
 * timeline and counted nowhere.
 */
export const OUTREACH_COUNTED_KEYS = { call: "calls", email: "emails", linkedin: "linkedin" } as const;

/** The roles a picklist's option takes, the values `set_picklist_option`'s role accepts. */
export const OPTION_ROLE_VALUES = [...TOPIC_ROLES, ...DISQUALIFY_REASON_ROLES, ...PARTNER_KIND_ROLES, ...CALL_OUTCOME_ROLES, ...OUTREACH_CHANNEL_ROLES] as const;

/** A partnership-lead status's roles. Set by migration 0175 and never changed, so no tool takes them. */
export const PARTNER_LEAD_STATUS_ROLES = ["start", "converted", "disqualified"] as const;

/** A lead stage's roles. Set by migration 0143 and never changed, so no tool takes them. */
export const LEAD_STAGE_ROLES = [
  "start",
  "attempted",
  "reached",
  "meeting_booked",
  "meeting_held",
  "converted",
  "parked",
  "disqualified",
] as const;

/** A pipeline's milestone step's roles: what reaching it fills the step in. */
export const MILESTONE_STEP_ROLES = ["negotiation", "won", "lost"] as const;

/** A paper kind's one role: signed, it closes the deal. */
export const PAPER_KIND_ROLES = ["closes"] as const;

export type OptionRole =
  | (typeof OPTION_ROLE_VALUES)[number]
  | (typeof LEAD_STAGE_ROLES)[number]
  | (typeof PARTNER_LEAD_STATUS_ROLES)[number]
  | (typeof MILESTONE_STEP_ROLES)[number]
  | (typeof PAPER_KIND_ROLES)[number];

export const OPTION_ROLES: Partial<Record<ListKind, readonly OptionRole[]>> = {
  decision_topic: TOPIC_ROLES,
  disqualify_reason: DISQUALIFY_REASON_ROLES,
  lead_stage: LEAD_STAGE_ROLES,
  partner_kind: PARTNER_KIND_ROLES,
  call_outcome: CALL_OUTCOME_ROLES,
  partner_lead_status: PARTNER_LEAD_STATUS_ROLES,
  milestone_step: MILESTONE_STEP_ROLES,
  paper_kind: PAPER_KIND_ROLES,
  outreach_channel: OUTREACH_CHANNEL_ROLES,
};

/** Lists whose roles are written by a migration and never moved: a rule asks them, so no edit changes them. */
export const FIXED_ROLE_LISTS: ReadonlySet<ListKind> = new Set(["lead_stage", "partner_lead_status"]);
