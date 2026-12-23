/**
 * Client-safe: no server imports. The engine decides every call (`lib/engine/power.ts`); the console only times the
 * gap and asks.
 */

import { CUSTOMERS, PHONE } from "@/lib/place-names";

export const DIAL_MODES = ["preview", "power"] as const;
export type DialMode = typeof DIAL_MODES[number];
export const POWER_GAP_LIMITS = { min: 0, max: 30, default: 5 } as const;

type PowerState = "running" | "paused" | "stopped";
export type PowerReason = "paused" | "stopped" | "no_lead_now" | "cap_reached" | "budget_reached" | "not_placed" | "not_available"
  | "session_gone" | "engine_restarted" | "campaign_not_power"
  | "fennec_unreachable"
  | "outside_hours";
/**
 * The first four are about this moment and leave the run running. `not_running` changes nothing. The rest pause the run, and
 * `session_gone` stops it.
 */
export type PowerRefusal = "on_call" | "wrapup_owed" | "offer_ringing" | "stale_session" | "not_running"
  | "checking"
  // Every live-call slot of the client (or a line out) is in use: a moment's refusal: the lead is kept and the console
  // asks again shortly, the run running.
  | "slot_full"
  | "not_available" | "no_lead_now" | "cap_reached" | "budget_reached" | "not_placed" | "session_gone" | "fennec_unreachable" | "outside_hours";
export const POWER_TRANSIENT: readonly PowerRefusal[] = ["on_call", "wrapup_owed", "offer_ringing", "stale_session", "not_running", "checking", "slot_full"];
export const POWER_WAIT: readonly PowerRefusal[] = ["slot_full", "checking"];
export const POWER_WAIT_WORDS: Partial<Record<PowerRefusal, string>> = {
  slot_full: "Every line is in use. Waiting for one to free up…",
  checking: "Checking the do-not-call list in Customers…",
};

export interface PowerView {
  runId: string;
  state: PowerState;
  campaignId: string;
  campaignName: string;
  reason: PowerReason | null;
  calls: number;
  gapSeconds: number;
}

export type PowerAction = { action: "start"; campaignId: string } | { action: "pause" | "resume" | "stop" };
export type PowerActionRefusal = "campaign_not_found" | "campaign_not_power" | "campaign_not_active" | "purpose_not_enabled" | "already_running"
  | "no_run" | "stopped" | "stale_session";

export const POWER_REASON_WORDS: Record<PowerReason, string> = {
  paused: "You paused auto-dial.",
  stopped: "You stopped auto-dial.",
  no_lead_now: "Nobody on the list can be called now. Everyone has been called, is waiting for their next try, or it is outside calling hours.",
  cap_reached: "A calling limit is reached for now.",
  budget_reached: "Today’s calling budget is reached.",
  not_placed: "The last call couldn’t be placed. Check the line, then resume.",
  not_available: "You went unavailable, so auto-dial paused.",
  session_gone: "You were signed out of the phone, so auto-dial stopped.",
  engine_restarted: `${PHONE} restarted, so auto-dial paused. Resume when you’re ready.`,
  campaign_not_power: "A manager turned auto-dial off for this list.",
  outside_hours: "It’s outside calling hours, so auto-dial paused. Resume when calling hours start.",
  fennec_unreachable: `${CUSTOMERS} didn’t answer, so ${PHONE} couldn’t check its do-not-call list. Resume to try again.`,
};
export const POWER_ACTION_WORDS: Record<PowerActionRefusal, string> = {
  campaign_not_found: "That campaign isn’t one you can call.",
  campaign_not_power: "Auto-dial isn’t turned on for this list. A manager turns it on in Settings.",
  campaign_not_active: "This campaign isn’t running.",
  purpose_not_enabled: "Your team can’t make this kind of call.",
  already_running: "Auto-dial is already on.",
  no_run: "Auto-dial isn’t on.",
  stopped: "Auto-dial has stopped. Start it again.",
  stale_session: "Your phone was opened somewhere else. Reload this page.",
};
