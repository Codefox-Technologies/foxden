/**
 * Client-safe: no server imports. An edit of an outcome set makes a new version, and a call keeps the version it was dialled under, so
 * history never changes meaning. A campaign's caps, window profile and next-eligible times are admission rules, checked again at the
 * moment of dialling, not only when a retry is planned.
 */

import type { DialMode, POWER_GAP_LIMITS } from "./power";

export const OUTCOME_FLAG_KEYS = ["humanAnswered", "contact", "success", "optOut", "terminal", "callback", "machine"] as const;
export type OutcomeFlagKey = typeof OUTCOME_FLAG_KEYS[number];
export type OutcomeFlags = Record<OutcomeFlagKey, boolean>;

/** `code` is what history, reports and retry rules name it by; it never changes meaning. */
export interface OutcomeDef {
  code: string;
  label: string;
  /** Shown to agents, and given to the AI summary as the outcome's meaning. */
  description: string | null;
  category: string;
  hotkey: string | null;
  flags: OutcomeFlags;
}
export interface OutcomeGroupDef { code: string; label: string; outcomes: OutcomeDef[] }
export interface OutcomeSetDefinition { groups: OutcomeGroupDef[] }
export type OutcomeDirection = "inbound" | "outbound";
export type BuiltinOutcomeSet = "provisional-m1" | "outbound-p2";

export interface OutcomeSetSummary {
  id: string;
  name: string;
  direction: OutcomeDirection;
  /** The built-in set's key, or null for one an admin made. Built-ins are never edited (make a copy: `fromSetId`). */
  builtin: BuiltinOutcomeSet | null;
  version: number;
  outcomes: number;
  archived: boolean;
  usedBy: number;
  updatedAt: string;
}
export interface OutcomeSetDetail extends OutcomeSetSummary {
  definition: OutcomeSetDefinition;
  versions: { version: number; createdAt: string; createdBy: string | null }[];
  campaigns: { id: string; name: string; state: CampaignState }[];
}
export interface OutcomeSetPost { name: string; definition?: OutcomeSetDefinition; fromSetId?: string }
/** A new definition makes version + 1. Archiving refuses while a campaign that isn't archived uses it. */
export interface OutcomeSetPatch { version: number; name?: string; definition?: OutcomeSetDefinition; archived?: boolean }

export interface CallOutcomeSet {
  id: string;
  version: number;
  name: string;
  builtin: BuiltinOutcomeSet | null;
  direction: OutcomeDirection;
  groups: { code: string; label: string; outcomes: { code: string; label: string; description: string | null; hotkey: string | null; flags: OutcomeFlags }[] }[];
}

/** Never a system outcome's code. */
export const OUTCOME_CODE_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;
export const OUTCOME_SET_LIMITS = { groups: 8, outcomesPerGroup: 12, outcomes: 30, label: 40, description: 200, name: 80 } as const;

export const SYSTEM_OUTCOMES = ["busy", "no-answer", "network-failure", "failed", "cancelled-by-us", "agent-lost", "invalid-number"] as const;
export type SystemOutcome = typeof SYSTEM_OUTCOMES[number];
/**
 * `invalid-number` is not one: that number is retired from the lead at once and the next active one is tried after the
 * minimum delay.
 */
export const RETRY_SYSTEM_OUTCOMES = ["busy", "no-answer", "network-failure", "failed", "cancelled-by-us", "agent-lost"] as const satisfies readonly SystemOutcome[];
export const SYSTEM_OUTCOME_WORDS: Record<SystemOutcome, string> = {
  busy: "Busy",
  "no-answer": "No answer (the ring time ran out)",
  "network-failure": "The network failed",
  failed: "Couldn’t place the call",
  "cancelled-by-us": "Ended by us before an answer",
  "agent-lost": "Answered, but no agent was there; never sooner than 72 hours later",
  "invalid-number": "Number not in service",
};

export type NumberKind = "mobile" | "landline" | "other" | "unknown";
/**
 * `delay`: minutes, the Nth match waits the Nth delay (the last repeats). `cap`: after this many attempts matching it, the lead closes.
 * `advance`: the next attempt goes to the lead's next active number. The first rule that matches decides; no match closes the lead,
 * and a terminal or opt-out outcome is never retried.
 */
export interface RetryRule {
  outcomes: string[];
  numberKinds: NumberKind[] | null;
  delaysMinutes: number[];
  cap: number;
  advance: boolean;
}
/**
 * `lifetime` counts the lead's attempts; `daily` (the callee's local day) and `rolling24h` count every call this client made to any of
 * the lead's numbers, from any source.
 */
export interface CampaignCaps { lifetime: number; daily: number; rolling24h: number }

export const RETRY_LIMITS = { rules: 20, delays: 10, minDelayMinutes: 10, maxDelayMinutes: 30 * 24 * 60, maxCap: 10 } as const;
export const CAP_LIMITS: Record<keyof CampaignCaps, readonly [number, number]> = { lifetime: [1, 20], daily: [1, 10], rolling24h: [1, 10] };
export const RING_LIMITS = { min: 15, max: 40, default: 25 } as const;
/** A person who answered and found nobody (`agent-lost`) is not called again for 72 hours. */
export const ABANDON_LOCKOUT_HOURS = 72;
export const DEFAULT_CAPS: CampaignCaps = { lifetime: 6, daily: 2, rolling24h: 2 };

export type CampaignState = "draft" | "active" | "paused" | "archived";
export type CampaignPurpose = "reply" | "service" | "sales";
/**
 * On top of the line's own business hours, which always apply. `za-cpa`: Mon–Fri 08:00–20:00, Sat 09:00–13:00, never Sundays or public
 * holidays, no new call in the last 5 minutes. A sales campaign is always `za-cpa`. A profile only ever narrows.
 */
export type WindowProfile = "line-hours" | "za-cpa";

export type CampaignLeadState = "new" | "previewing" | "resting" | "blocked" | "done";
/** `outreach`, a row an outreach sequence fed, taken off because the person stopped or moved on there. */
export type LeadCloseReason = "called" | "expired" | "archived" | "terminal" | "opted-out" | "callback" | "exhausted" | "no-rule" | "no-numbers" | "outreach";
/** An attempt whose placement is unknown (never retried by itself), or an answered call with no wrap-up yet. */
export type LeadHeldReason = "unresolved" | "awaiting-disposition";

export interface CampaignLeadCounts {
  new: number;
  due: number;
  resting: number;
  previewing: number;
  blocked: number;
  done: number;
}

export interface CampaignSummary {
  id: string;
  name: string;
  state: CampaignState;
  clientId: string;
  clientName: string;
  purpose: CampaignPurpose;
  lists: number;
  leads: CampaignLeadCounts;
  today: { dials: number; connects: number; contacts: number };
  version: number;
  updatedAt: string;
}
interface CampaignList {
  id: string; name: string; state: string; remaining: number | null; numberId: string | null;
  resting: number;
}
export interface CampaignDetail extends CampaignSummary {
  /** Null: each number's own line (`dialLine`). */
  numberId: string | null;
  windowProfile: WindowProfile;
  ringSeconds: number;
  dialMode: DialMode;
  powerGapSeconds: number;
  outcomeSet: { id: string; name: string; version: number; builtin: BuiltinOutcomeSet | null };
  retryRules: RetryRule[];
  caps: CampaignCaps;
  listsDetail: CampaignList[];
  createdBy: string;
  createdAt: string;
  activatedAt: string | null;
  archivedAt: string | null;
}

export interface CampaignsResponse {
  campaigns: CampaignSummary[];
  outcomeSets: OutcomeSetSummary[];
  clients: { id: string; name: string; lines: { id: string; label: string | null; number: string }[] }[];
  lists: { id: string; name: string; clientId: string | null; purpose: CampaignPurpose | null; campaignId: string | null; remaining: number | null }[];
  systemOutcomes: { code: SystemOutcome; label: string; retryable: boolean }[];
  limits: { ring: typeof RING_LIMITS; caps: typeof CAP_LIMITS; retry: typeof RETRY_LIMITS; outcomeSet: typeof OUTCOME_SET_LIMITS; powerGap: typeof POWER_GAP_LIMITS };
  defaults: { caps: CampaignCaps; ringSeconds: number; windowProfile: WindowProfile };
}

export interface CampaignPost {
  name: string;
  clientId: string;
  purpose: CampaignPurpose;
  numberId?: string | null;
  windowProfile?: WindowProfile;
  ringSeconds?: number;
  dialMode?: DialMode;
  powerGapSeconds?: number;
  outcomeSetId?: string;
  retryRules?: RetryRule[];
  caps?: CampaignCaps;
}
export interface CampaignPatch {
  version: number;
  name?: string;
  purpose?: CampaignPurpose;
  numberId?: string | null;
  windowProfile?: WindowProfile;
  ringSeconds?: number;
  dialMode?: DialMode;
  powerGapSeconds?: number;
  outcomeSetId?: string;
  retryRules?: RetryRule[];
  caps?: CampaignCaps;
}
export interface CampaignStatePost { version: number; to: "active" | "paused" | "archived" }
/** Each must be this client's, of this campaign's kind of call, not archived and in no other campaign. */
export interface CampaignListsPut { version: number; listIds: string[] }

export interface CampaignLeadRow {
  id: string;
  listId: string;
  row: number;
  name: string;
  state: CampaignLeadState;
  closeReason: LeadCloseReason | null;
  heldReason: LeadHeldReason | null;
  nextEligibleAt: string | null;
  nextNumber: string | null;
  attempts: number;
  lastAttemptAt: string | null;
  callerNumberId: string | null;
}
export interface CampaignLeadsPage { leads: CampaignLeadRow[]; page: number; pages: number; total: number }
/**
 * `PATCH /api/admin/campaigns/[id]/leads/[leadId]` → `{ lead }`: the lead's own caller ID (the first link of the
 * chain; null removes it), and/or: for a held lead, `release` with a reason: a person decides it may be called again.
 */
export interface CampaignLeadPatch { callerNumberId?: string | null; release?: { reason: string } }

export type CampaignConflict =
  | "stale_version" | "archived" | "invalid_transition" | "builtin" | "in_use" | "has_lists"
  | "list_unavailable" | "outcome_set_unavailable" | "no_line" | "not_held"
  | "leads_in_flight" | "no_caller_id" | "name_taken";
export const CAMPAIGN_CONFLICT_WORDS: Record<CampaignConflict, string> = {
  stale_version: "Someone else changed this since you opened it. Reload and try again.",
  archived: "It’s archived, so it can’t change.",
  invalid_transition: "A campaign can’t go to that state from where it is.",
  builtin: "Built-in outcome sets can’t be changed. Make a copy and change that.",
  in_use: "A campaign still uses this outcome set.",
  has_lists: "Take the lists out of the campaign first.",
  list_unavailable: "A list isn’t one this campaign can hold (another client, another kind of call, archived, or in another campaign).",
  outcome_set_unavailable: "That outcome set can’t be used (archived, inbound, or another instance’s).",
  no_line: "That line isn’t one of this client’s numbers on this instance.",
  not_held: "That lead isn’t held, so there is nothing to release.",
  leads_in_flight: "Some of its leads still have a call in progress, are held for someone to check, or are waiting for a wrap-up.",
  no_caller_id: "Choose a number to call from for this campaign: the number to call from under Settings → Calling rules belongs to another client.",
  name_taken: "Another outcome set has this name now. Rename this one to bring it back.",
};
export function leadsInFlightWords(n: number): string {
  return n === 1 ? "1 lead still has a call in progress, is held for someone to check, or is waiting for a wrap-up. Try again once it’s settled."
    : `${n} leads still have a call in progress, are held for someone to check, or are waiting for a wrap-up. Try again once they’re settled.`;
}
