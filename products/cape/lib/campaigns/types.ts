/**
 * Plan 03 P7 (stage 8b-1): campaigns, configurable two-level outcomes and retry rules — the shapes the admin API sends
 * and takes, and the words Settings → Campaigns and Settings → Outcome sets (stage 8b-2) say. Client-safe: no server imports. SQL 0053 is normative.
 *
 * **An outcome set** is two levels deep — groups ("Connected", "No contact"), each holding the outcomes an agent picks at
 * wrap-up — and every outcome carries the `01` §1.3 flags. The two sets Cape shipped fixed in code (the provisional
 * inbound set and plan 03 P2's outbound set) are now its two **built-in** sets, rows like any other (`builtin` names
 * them), never edited. An admin makes others for campaigns. An edit makes a new **version**; a call keeps the version it
 * was dialled under (`outbound_attempts.outcome_set_version`), so history never changes meaning.
 *
 * **A campaign** holds lists of one client and one kind of call, and says how they are called: its caller ID (the chain is
 * lead → list → campaign → line, `01` §2.7), its window profile, its ring time (15–40 s), its outcome set, its retry rules
 * and its caps, and how its leads are dialled — preview (the agent presses Call on each) or, since plan 07 P3, power (Cape
 * dials her next lead after each call, `./power.ts`). Every call from a campaign is still checked by the lawful-call
 * admission at the dial, at the agent's join and at the executor's fence — the campaign's caps, its window profile and the
 * lead's next-eligible time are admission rules, so they hold at the moment of dialling, not only when a retry is planned.
 *
 * **Retry rules** decide when a lead is called again, computed when each attempt ends (`06` ES-25: placed and unknown
 * attempts count, a never-executed one does not). An unknown placement is never retried by itself (CB-24): the lead is
 * held for a person. An outcome no rule matches closes the lead.
 */

import type { DialMode, POWER_GAP_LIMITS } from "./power";

// ---------------------------------------------------------------------------------------------------------------------
// Outcomes

/** `01` §1.3's flags (agent-selectable is implied: every outcome in a set is one the agent may pick). */
export const OUTCOME_FLAG_KEYS = ["humanAnswered", "contact", "success", "optOut", "terminal", "callback", "machine"] as const;
export type OutcomeFlagKey = typeof OUTCOME_FLAG_KEYS[number];
export type OutcomeFlags = Record<OutcomeFlagKey, boolean>;
export const OUTCOME_FLAG_WORDS: Record<OutcomeFlagKey, string> = {
  humanAnswered: "A person answered",
  contact: "Reached the right person",
  success: "A success (sale, booking, promise)",
  optOut: "Asked not to be called; puts every number of the lead on the do-not-call list",
  terminal: "Never called again from this campaign",
  callback: "Opens the callback picker",
  machine: "An answering machine or voicemail",
};

/** One outcome an agent picks. `code` is what history, reports and retry rules name it by; it never changes meaning. */
export interface OutcomeDef {
  code: string;
  label: string;
  /** What it means, in a sentence — shown to agents, and given to the AI summary as the outcome's meaning. */
  description: string | null;
  /** The reporting roll-up (`01` §1.3 "Category"); defaults to the group's code. */
  category: string;
  /** A single key (0–9, a–z) that picks it on the wrap-up screen; null = by position. */
  hotkey: string | null;
  flags: OutcomeFlags;
}
export interface OutcomeGroupDef { code: string; label: string; outcomes: OutcomeDef[] }
export interface OutcomeSetDefinition { groups: OutcomeGroupDef[] }
export type OutcomeDirection = "inbound" | "outbound";
/** The built-in sets' keys — also their names in the log (`wrapup.recorded.outcomeSet`), as they always were. */
export type BuiltinOutcomeSet = "provisional-m1" | "outbound-p2";

/** `GET /api/admin/outcome-sets` → `{ sets: OutcomeSetSummary[] }` (the built-ins and this instance's own). */
export interface OutcomeSetSummary {
  id: string;
  name: string;
  direction: OutcomeDirection;
  /** The built-in set's key, or null for one an admin made. Built-ins are never edited (make a copy: `fromSetId`). */
  builtin: BuiltinOutcomeSet | null;
  version: number;
  outcomes: number;
  archived: boolean;
  /** Campaigns (not archived) that use it. */
  usedBy: number;
  updatedAt: string;
}
/** `GET /api/admin/outcome-sets/[id]` → `{ set: OutcomeSetDetail }`. */
export interface OutcomeSetDetail extends OutcomeSetSummary {
  definition: OutcomeSetDefinition;
  versions: { version: number; createdAt: string; createdBy: string | null }[];
  campaigns: { id: string; name: string; state: CampaignState }[];
}
/** `POST /api/admin/outcome-sets` → 201 `{ set }`. Outbound only (inbound calls keep the built-in set in 8b-1). A copy of
 * another set when `fromSetId` is given and `definition` is not. */
export interface OutcomeSetPost { name: string; definition?: OutcomeSetDefinition; fromSetId?: string }
/** `PATCH /api/admin/outcome-sets/[id]` → `{ set }`. `version` is the version the editor read (409 `stale_version` if it moved);
 * a new definition makes version + 1. Archiving refuses while a campaign that isn't archived uses it. */
export interface OutcomeSetPatch { version: number; name?: string; definition?: OutcomeSetDefinition; archived?: boolean }

/** The outcomes a call's wrap-up offers (`GET /api/agent/outcome-set?interactionId=` → `{ outcomeSet }`): the version it
 * was dialled under. The console's wrap-up draws its keys from this (stage 8b-2, `app/console/outcome-keys.ts`). */
export interface CallOutcomeSet {
  id: string;
  version: number;
  name: string;
  builtin: BuiltinOutcomeSet | null;
  direction: OutcomeDirection;
  groups: { code: string; label: string; outcomes: { code: string; label: string; description: string | null; hotkey: string | null; flags: OutcomeFlags }[] }[];
}

/** An outcome code: lower case, digits and `_`, starting with a letter (never a system outcome's code). */
export const OUTCOME_CODE_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;
export const OUTCOME_SET_LIMITS = { groups: 8, outcomesPerGroup: 12, outcomes: 30, label: 40, description: 200, name: 80 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// System outcomes — set by Cape from the call itself, never picked by an agent (`lib/outbound/status.ts`)

export const SYSTEM_OUTCOMES = ["busy", "no-answer", "network-failure", "failed", "cancelled-by-us", "agent-lost", "invalid-number"] as const;
export type SystemOutcome = typeof SYSTEM_OUTCOMES[number];
/**
 * The system outcomes a retry rule may name. `invalid-number` is not one: that number is retired from the lead at once and
 * the lead's next active number is tried after the minimum delay (none left: the lead closes, `no-numbers`).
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

// ---------------------------------------------------------------------------------------------------------------------
// Retry rules and caps

export type NumberKind = "mobile" | "landline" | "other" | "unknown";
/**
 * One rule (`01` §1.6): **match** — the outcomes it applies to (system or the campaign set's own codes), optionally only on
 * some kinds of number; **delay** — a ladder in minutes, the Nth time this rule matches the lead it waits the Nth delay (the
 * last repeats); **cap** — after this many attempts end matching it, the lead closes (`exhausted`); **advance** — the next
 * attempt goes to the lead's next active number. The first rule that matches decides. An outcome no rule matches closes
 * the lead (`no-rule`); a terminal or opt-out outcome is never retried, whatever the rules say.
 */
export interface RetryRule {
  outcomes: string[];
  numberKinds: NumberKind[] | null;
  delaysMinutes: number[];
  cap: number;
  advance: boolean;
}
/**
 * The caps above every rule (`01` §1.4 item 4): the lead's attempts in its lifetime; and, counting every call this client
 * made to any of the lead's numbers (any source), at most `daily` in the callee's local day and at most `rolling24h` in any
 * 24 hours. Checked by the admission at the dial, the join and the fence (attempts count per `06` ES-25).
 */
export interface CampaignCaps { lifetime: number; daily: number; rolling24h: number }

export const RETRY_LIMITS = { rules: 20, delays: 10, minDelayMinutes: 10, maxDelayMinutes: 30 * 24 * 60, maxCap: 10 } as const;
export const CAP_LIMITS: Record<keyof CampaignCaps, readonly [number, number]> = { lifetime: [1, 20], daily: [1, 10], rolling24h: [1, 10] };
export const RING_LIMITS = { min: 15, max: 40, default: 25 } as const;
/** `01` §1.4 item 5: a person who answered and found nobody (`agent-lost`) is not called again for 72 hours (UK/SA profiles). */
export const ABANDON_LOCKOUT_HOURS = 72;
export const DEFAULT_CAPS: CampaignCaps = { lifetime: 6, daily: 2, rolling24h: 2 };

// ---------------------------------------------------------------------------------------------------------------------
// Campaigns

export type CampaignState = "draft" | "active" | "paused" | "archived";
export type CampaignPurpose = "reply" | "service" | "sales";
/**
 * When a campaign may call, on top of the line's own business hours (which always apply): `line-hours` adds nothing;
 * `za-cpa` adds the SA marketing profile (Mon–Fri 08:00–20:00, Sat 09:00–13:00, never Sundays or public holidays, no new
 * call in the last 5 minutes). A sales campaign is always `za-cpa`. A profile only ever narrows.
 */
export type WindowProfile = "line-hours" | "za-cpa";
export const WINDOW_PROFILE_WORDS: Record<WindowProfile, string> = {
  "line-hours": "The line’s business hours",
  "za-cpa": "The line’s hours, and for South African numbers the South African marketing hours (Mon–Fri 08:00–20:00, Sat 09:00–13:00, never Sundays or public holidays)",
};

/** Where a lead stands on a campaign (`leads.state`, with 0053's `resting` and `blocked`). */
export type CampaignLeadState = "new" | "previewing" | "resting" | "blocked" | "done";
/** Why a lead closed. 8a's `called` / `expired` / `archived`, and the retry engine's. */
export type LeadCloseReason = "called" | "expired" | "archived" | "terminal" | "opted-out" | "callback" | "exhausted" | "no-rule" | "no-numbers";
/** Why a lead is held for a person: an attempt whose placement is unknown (never retried by itself, CB-24), or an answered
 * call with no wrap-up yet. */
export type LeadHeldReason = "unresolved" | "awaiting-disposition";
export const LEAD_CLOSE_WORDS: Record<LeadCloseReason, string> = {
  called: "Called", expired: "Expired", archived: "List archived", terminal: "Final outcome", "opted-out": "Asked not to be called",
  callback: "A callback was booked", exhausted: "No attempts left", "no-rule": "No retry rule for that outcome", "no-numbers": "No number left to call",
};
export const LEAD_HELD_WORDS: Record<LeadHeldReason, string> = {
  unresolved: "Cape doesn’t know whether the last call went out; it won’t call again until someone releases the lead.",
  "awaiting-disposition": "The last call was answered and has no wrap-up yet.",
};

export interface CampaignLeadCounts {
  /** Never called (or never placed), eligible. */
  new: number;
  /** Resting, due now. */
  due: number;
  /** Resting, due later. */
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
  /** Stage 10 P2: today's calls (the reporting zone's day so far), as the outbound report counts them. */
  today: { dials: number; connects: number; contacts: number };
  version: number;
  updatedAt: string;
}
export interface CampaignList {
  id: string; name: string; state: string; remaining: number | null; numberId: string | null;
  /** 8b-2 (8b-1 follow-up N3): its leads resting with a planned time still ahead — taking the list out clears those plans. */
  resting: number;
}
export interface CampaignDetail extends CampaignSummary {
  /** The campaign's own caller ID, or null: each number's own line (`dialLine`: its country, else the cheapest, else Settings →
   * Calling's fallback line). */
  numberId: string | null;
  windowProfile: WindowProfile;
  ringSeconds: number;
  /** Plan 07 P3: preview (the agent presses Call) or power (Cape dials her next lead), and the gap before a power call. */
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

/** `GET /api/admin/campaigns` */
export interface CampaignsResponse {
  campaigns: CampaignSummary[];
  /** Outbound sets a campaign can use (not archived). */
  outcomeSets: OutcomeSetSummary[];
  clients: { id: string; name: string; lines: { id: string; label: string | null; number: string }[] }[];
  /** Ready lists, and which campaign each is in. */
  lists: { id: string; name: string; clientId: string | null; purpose: CampaignPurpose | null; campaignId: string | null; remaining: number | null }[];
  systemOutcomes: { code: SystemOutcome; label: string; retryable: boolean }[];
  limits: { ring: typeof RING_LIMITS; caps: typeof CAP_LIMITS; retry: typeof RETRY_LIMITS; outcomeSet: typeof OUTCOME_SET_LIMITS; powerGap: typeof POWER_GAP_LIMITS };
  defaults: { caps: CampaignCaps; ringSeconds: number; windowProfile: WindowProfile };
}

/** `POST /api/admin/campaigns` → 201 `{ campaign }` — a draft. Omitted fields take the defaults; `retryRules` omitted =
 * `defaultRetryRules` for the set (`lib/campaigns/retry.ts`). */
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
/** `PATCH /api/admin/campaigns/[id]` → `{ campaign }`. `version` is what the editor read. `purpose` only while it has no lists. */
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
/** `POST /api/admin/campaigns/[id]/state` → `{ campaign }`. draft → active; active ⇄ paused; any → archived (final). */
export interface CampaignStatePost { version: number; to: "active" | "paused" | "archived" }
/** `PUT /api/admin/campaigns/[id]/lists` → `{ campaign }`: the lists it holds, replaced. Each must be this client's, of this
 * campaign's kind of call, not archived and in no other campaign. */
export interface CampaignListsPut { version: number; listIds: string[] }

/** `GET /api/admin/campaigns/[id]/leads?state=&page=` → one page of the campaign's leads. */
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
/** `PATCH /api/admin/campaigns/[id]/leads/[leadId]` → `{ lead }`: the lead's own caller ID (the first link of the chain; null
 * removes it), and/or — for a held lead — `release` with a reason: a person decides it may be called again (CB-24). */
export interface CampaignLeadPatch { callerNumberId?: string | null; release?: { reason: string } }

/** 409 codes from the campaign and outcome-set routes. */
export type CampaignConflict =
  | "stale_version" | "archived" | "invalid_transition" | "builtin" | "in_use" | "has_lists"
  | "list_unavailable" | "outcome_set_unavailable" | "no_line" | "not_held"
  // 8b-1 review fixes: leads still in flight; no caller ID of this client; a set's name reused. (`custom_outcome_set`
  // went with 8b-2: the console draws a call's own set, so a campaign may run on any outbound set.)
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
  no_caller_id: "Set a caller ID for this campaign: Settings → Calling’s fallback line belongs to another client.",
  name_taken: "Another outcome set has this name now. Rename this one to bring it back.",
};
/** `leads_in_flight` with its count — the 409's `message`. */
export function leadsInFlightWords(n: number): string {
  return n === 1 ? "1 lead still has a call in progress, is held for someone to check, or is waiting for a wrap-up. Try again once it’s settled."
    : `${n} leads still have a call in progress, are held for someone to check, or are waiting for a wrap-up. Try again once they’re settled.`;
}
