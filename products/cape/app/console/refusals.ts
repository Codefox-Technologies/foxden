/**
 * Review F5 (screens I4): a console request's refusal in the agent's words, from the HTTP status and the body's `code`
 * (none when the body was not JSON — a proxy's page during a deploy roll). Codes with their own handling (a lead's
 * forced offline, a replaced console, a dial's admission) never reach here as words; this is what everything else says.
 * The code itself is never shown: it means nothing to an agent, and "try again" is only said where it can help.
 */
import { blockedCountryOf, countryName } from "@/lib/outbound/rule-words";

/** The Settings screen a manager fixes the phone provider on (its menu row's name); a refusal naming it gets a link for an admin. */
export const PROVIDER_PLACE = "Settings → Phone provider";
const DOWN = "The server isn’t answering right now. A call you’re on carries on. Try again in a moment.";
/** Driver parity: a Twilio line with no TwiML App for the softphone (`lib/worker/http.ts` `softphoneUnconfigured`). The lead's strip says it too. */
export const SOFTPHONE_UNCONFIGURED = `Nobody can be put on a call yet: the phone provider isn’t fully set up. A manager can finish it in ${PROVIDER_PLACE}.`;
/** Driver parity: a Telnyx credential connection not safe for this server (`lib/driver/telnyx/device.ts`). */
export const AGENT_CONNECTION_UNSAFE = `Your phone can’t be connected: the phone provider isn’t set up for agents yet. A manager can check it in ${PROVIDER_PLACE}.`;
const WORDS: Record<string, string> = {
  softphone_unconfigured: SOFTPHONE_UNCONFIGURED,
  agent_connection_unsafe: AGENT_CONNECTION_UNSAFE,
  // Driver parity: a Twilio line with no headset-check app can mint no pre-flight token, and the console checks before
  // every Go available — so nobody can go available. It is the server's setting, not her headset.
  preflight_unavailable: `The headset check isn’t set up yet, so you can’t go available. A manager can finish the phone provider in ${PROVIDER_PLACE}.`,
  offer_gone: "This caller is no longer waiting. Choose another call.",
  // Full review m5: after a deploy the engine refuses calls' actions until it has checked every call with the provider.
  phone_system_reconnecting: "Reconnecting to the phone system. Try again in a few seconds.",
  // F1b I7: the engine runs idle until a phone account is saved.
  provider_unconfigured: `No phone provider is connected yet, so calls can’t be taken or made. A manager can connect one in ${PROVIDER_PLACE}.`,
  // A decline or a wrap-up on a call taken from her (a transfer's return, the hold cap) — the words controlError uses.
  not_your_call: "This call is no longer assigned to you.",
  unauthorized: "You’ve been signed out. Sign in again to take calls.",
  forbidden: "Your account can’t take calls any more. Ask your manager.",
  agent_leg_unavailable: DOWN,
  engine_unavailable: DOWN,
  // A contact's or a past call's Call (`POST /api/agent/dial` with its client): only that client's numbers call it.
  not_clients_line: "Not called: the number you chose to call from is another client’s. Choose Automatic, or one of this client’s numbers.",
  no_client_line: "Not called: this client has no number to call from. Ask a manager to add one in Settings → Numbers.",
};

/**
 * An outside number refused for a transfer or a consult, by its own reason (`lib/engine/external-transfer.ts`
 * `outsideReason`); the caller adds what to do instead. "Try again shortly" is never said: none of these clears in a moment.
 */
export const OUTSIDE_WORDS: Record<string, string> = {
  outside_no_caller_id: "An outside number can only take a call that came in: this call has no number of ours the customer dialled to show them.",
  outside_budget: "Today’s budget for outside calls has no room for this one. Your manager can raise it in Settings → Calling rules.",
  outside_limit: "The limit on outside calls is reached: as many as are allowed at once, or 50 in the last 24 hours.",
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
