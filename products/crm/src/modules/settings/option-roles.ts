import type { ListKind } from "./option-lists";

/**
 * A rule asks an option's role, never its key or name; a list absent here takes none. The migrations'
 * CHECK holds the same pairs, so keep them equal. decision_topic `cumulative`: every decision on the topic
 * stands, instead of the latest replacing the one before. disqualify_reason `reopens`: the loss was about
 * reaching the person, so the lead may be reopened. milestone_step: what reaching negotiation, won or lost
 * fills in. paper_kind `closes`: signed, it closes the deal. partner_kind `earns`: earns a referral
 * commission. call_outcome: `connected` and `meeting` are conversations, `no_contact` is still an attempt,
 * `wrong_number` is not, `do_not_contact` asked not to be called. lead_stage and partner_lead_status roles
 * are written by a migration and never moved. outreach_channel `outreach` is `outreach_channels` by
 * another name.
 */
const TOPIC_ROLES = ["cumulative"] as const;

const DISQUALIFY_REASON_ROLES = ["reopens"] as const;

const PARTNER_KIND_ROLES = ["earns"] as const;

export const CALL_OUTCOME_ROLES = ["connected", "meeting", "no_contact", "wrong_number", "do_not_contact"] as const;
export type CallOutcomeRole = (typeof CALL_OUTCOME_ROLES)[number];

const OUTREACH_CHANNEL_ROLES = ["outreach"] as const;

/** Each with the Overview's name for it. Any other channel is logged on the timeline and counted nowhere. */
export const OUTREACH_COUNTED_KEYS = { call: "calls", email: "emails", linkedin: "linkedin" } as const;

/** What `set_picklist_option`'s role accepts. */
export const OPTION_ROLE_VALUES = [...TOPIC_ROLES, ...DISQUALIFY_REASON_ROLES, ...PARTNER_KIND_ROLES, ...CALL_OUTCOME_ROLES, ...OUTREACH_CHANNEL_ROLES] as const;

/** Set by migration 0175 and never changed, so no tool takes them. */
const PARTNER_LEAD_STATUS_ROLES = ["start", "converted", "disqualified"] as const;

/** Set by migration 0143 and never changed, so no tool takes them. */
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

/** What reaching it fills the step in. */
export const MILESTONE_STEP_ROLES = ["negotiation", "won", "lost"] as const;

const PAPER_KIND_ROLES = ["closes"] as const;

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

/** Written by a migration and never moved: a rule asks them, so no edit may change them. */
export const FIXED_ROLE_LISTS: ReadonlySet<ListKind> = new Set(["lead_stage", "partner_lead_status"]);
