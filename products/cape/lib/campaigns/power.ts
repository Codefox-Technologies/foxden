/**
 * Plan 07 P3 (stage 10): power dialling — the shapes the console and Settings → Campaigns read, and the words they say.
 * Client-safe: no server imports. SQL 0065 is normative.
 *
 * A campaign says how its leads are dialled: `preview` (she presses Call on each) or `power` (after each call Cape takes
 * her next lead and dials it, after the campaign's gap). The engine decides every call (`lib/engine/power.ts`); the
 * console only times the gap and asks.
 */

export const DIAL_MODES = ["preview", "power"] as const;
export type DialMode = typeof DIAL_MODES[number];
/** D31: the gap before the next power call, editable per campaign. */
export const POWER_GAP_LIMITS = { min: 0, max: 30, default: 5 } as const;

export type PowerState = "running" | "paused" | "stopped";
/** Why a run is paused or stopped: the agent's own (`paused`, `stopped`) or Cape's. */
export type PowerReason = "paused" | "stopped" | "no_lead_now" | "cap_reached" | "budget_reached" | "not_placed" | "not_available"
  | "session_gone" | "engine_restarted" | "campaign_not_power"
  // Review F4 C1 (0075): Fennec did not answer, so its do-not-call list could not be checked.
  | "fennec_unreachable"
  // Review F4 M2 (0077): the line's hours, the SA sales hours or the campaign's are closed — the same for every lead.
  | "outside_hours";
/**
 * `POST /api/agent/power/next` refusals. The first four are about this moment (a call, a wrap-up or an inbound offer comes
 * first) and leave the run running: the console tries again after it. `not_running` changes nothing. The rest pause (or,
 * `session_gone`, stop) the run, with the reason.
 */
export type PowerRefusal = "on_call" | "wrapup_owed" | "offer_ringing" | "stale_session" | "not_running"
  // Review F4 C1: Fennec is still being asked about the next lead (the step's rounds ran out) — a moment's refusal.
  | "checking"
  // Review F4 I2: every live-call slot of the client (or a line out) is in use — a moment's refusal: the lead is kept and
  // the console asks again shortly, the run running.
  | "slot_full"
  | "not_available" | "no_lead_now" | "cap_reached" | "budget_reached" | "not_placed" | "session_gone" | "fennec_unreachable" | "outside_hours";
export const POWER_TRANSIENT: readonly PowerRefusal[] = ["on_call", "wrapup_owed", "offer_ringing", "stale_session", "not_running", "checking", "slot_full"];
/** Review F4 I2: the refusals at the dial the console waits out — it keeps the named lead and asks again in a moment. */
export const POWER_WAIT: readonly PowerRefusal[] = ["slot_full", "checking"];
export const POWER_WAIT_WORDS: Partial<Record<PowerRefusal, string>> = {
  slot_full: "Every line is in use. Waiting for one to free up…",
  checking: "Checking Fennec’s do-not-call list…",
};

/** What `GET /api/agent/status` carries as `power`, and every power action answers with. */
export interface PowerView {
  runId: string;
  state: PowerState;
  campaignId: string;
  campaignName: string;
  reason: PowerReason | null;
  calls: number;
  gapSeconds: number;
}

/** `POST /api/agent/power` */
export type PowerAction = { action: "start"; campaignId: string } | { action: "pause" | "resume" | "stop" };
export type PowerActionRefusal = "campaign_not_found" | "campaign_not_power" | "campaign_not_active" | "purpose_not_enabled" | "already_running"
  | "no_run" | "stopped" | "stale_session";

/** The run's state in plain words, for the strip. */
export const POWER_REASON_WORDS: Record<PowerReason, string> = {
  paused: "You paused power dialling.",
  stopped: "You stopped power dialling.",
  no_lead_now: "No lead can be called now. The list is done, the leads are resting, or it is outside calling hours.",
  cap_reached: "A calling limit is reached for now.",
  budget_reached: "Today’s calling budget is reached.",
  not_placed: "The last call couldn’t be placed. Check the line, then resume.",
  not_available: "You’re not available, so power dialling paused.",
  session_gone: "Your session ended, so power dialling stopped.",
  engine_restarted: "Cape restarted, so power dialling paused. Resume when you’re ready.",
  campaign_not_power: "This campaign isn’t set to power dialling any more.",
  outside_hours: "It’s outside calling hours, so power dialling paused. Resume when the calling window opens.",
  fennec_unreachable: "Fennec didn’t answer, so Cape couldn’t check its do-not-call list. Resume to try again.",
};
export const POWER_ACTION_WORDS: Record<PowerActionRefusal, string> = {
  campaign_not_found: "That campaign isn’t one you can call.",
  campaign_not_power: "This campaign isn’t set to power dialling.",
  campaign_not_active: "This campaign isn’t running.",
  purpose_not_enabled: "Your team can’t make this kind of call.",
  already_running: "Power dialling is already on.",
  no_run: "Power dialling isn’t on.",
  stopped: "Power dialling has stopped. Start it again.",
  stale_session: "Your session changed. Reload the console.",
};
