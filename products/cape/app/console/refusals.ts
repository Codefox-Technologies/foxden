/**
 * Review F5 (screens I4): a console request's refusal in the agent's words, from the HTTP status and the body's `code`
 * (none when the body was not JSON — a proxy's page during a deploy roll). Codes with their own handling (a lead's
 * forced offline, a replaced console, a dial's admission) never reach here as words; this is what everything else says.
 * The code itself is never shown: it means nothing to an agent, and "try again" is only said where it can help.
 */
import { blockedCountryOf, countryName } from "@/lib/outbound/rule-words";

/** The tab is "Provider" (it said "Phone provider"); a refusal naming it gets a link for an admin. */
export const PROVIDER_PLACE = "Settings → Provider";
const DOWN = "Cape isn’t answering right now. A call you’re on carries on. Try again in a moment.";
/** Driver parity: a Twilio line with no TwiML App for the softphone (`lib/worker/http.ts` `softphoneUnconfigured`). The lead's strip says it too. */
export const SOFTPHONE_UNCONFIGURED = "Cape can’t put anyone on a call yet: this server has no softphone app. A manager finds what’s missing in Settings → Provider.";
/** Driver parity: a Telnyx credential connection not safe for this server (`lib/driver/telnyx/device.ts`). */
export const AGENT_CONNECTION_UNSAFE = "Cape won’t sign phones in: its Telnyx connection for agents isn’t set up for this server. A manager checks “Agents’ connection” in Settings → Provider (or runs scripts/telnyx-setup.ts --apply).";
const WORDS: Record<string, string> = {
  softphone_unconfigured: SOFTPHONE_UNCONFIGURED,
  agent_connection_unsafe: AGENT_CONNECTION_UNSAFE,
  // Driver parity: a Twilio line with no headset-check app can mint no pre-flight token, and the console checks before
  // every Go available — so nobody can go available. It is the server's setting, not her headset.
  preflight_unavailable: "Cape’s headset check isn’t set up on this server, so you can’t go available yet. A manager finds what’s missing in Settings → Provider.",
  offer_gone: "This caller is no longer waiting. Choose another call.",
  // Full review m5: after a deploy the engine refuses calls' actions until it has checked every call with the provider.
  phone_system_reconnecting: "Reconnecting to the phone system. Try again in a few seconds.",
  // F1b I7: the engine runs idle until a phone account is saved.
  provider_unconfigured: "No phone provider is connected yet, so Cape can’t take or make calls. A manager connects one in Settings → Provider.",
  // A decline or a wrap-up on a call taken from her (a transfer's return, the hold cap) — the words controlError uses.
  not_your_call: "This call is no longer assigned to you.",
  unauthorized: "You’ve been signed out. Sign in again to take calls.",
  forbidden: "Your account doesn’t have access to the console any more. Ask a manager.",
  agent_leg_unavailable: DOWN,
  engine_unavailable: DOWN,
};

/**
 * An outside number refused for a transfer or a consult, by its own reason (`lib/engine/external-transfer.ts`
 * `outsideReason`); the caller adds what to do instead. "Try again shortly" is never said: none of these clears in a moment.
 */
export const OUTSIDE_WORDS: Record<string, string> = {
  outside_no_caller_id: "An outside number can only take a call that came in: this call has no number of ours the customer dialled to show them.",
  outside_budget: "Today’s budget for outside calls has no room for this one. A manager can raise it in Settings → Calling.",
  outside_limit: "Cape’s limit on outside calls is reached: as many as are allowed at once, or 50 in the last 24 hours.",
};

/**
 * A transfer that came back to the agent who sent it, in its chip's words. An outside number the phone
 * provider refused for its country (`provider_country_blocked:<ISO>`, Twilio's geo permissions) was never rung, and says so.
 */
export function returnedWords(returned: { cause: string; refused?: string | null }): string {
  const country = blockedCountryOf(returned.refused);
  return country === undefined ? "Transfer not answered: the caller is back with you"
    : `Transfer not placed: the phone provider blocks calls to ${country ? countryName(country) : "that country"}. The caller is back with you`;
}

export function refusalWords(status: number, code: unknown): string {
  if (typeof code === "string" && WORDS[code]) return WORDS[code];
  if (status === 401) return WORDS.unauthorized;
  if (status === 502 || status === 503 || status === 504) return DOWN;
  return "That didn’t go through. Try again.";
}

/** A code the console words the same wherever it lands (the dial pad's and the worklist's refusals too), or null. */
export function knownRefusal(code: string | undefined): string | null {
  return (code && WORDS[code]) || null;
}
