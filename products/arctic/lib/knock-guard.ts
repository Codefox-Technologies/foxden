import type { Meeting, MeetingStatus } from "./types";

/**
 * Sending the bot again withdraws the knock of one still in the waiting room, and Google Meet soon refuses a
 * visitor that keeps knocking and withdrawing. The dispatch path and the meeting banner both ask here, so no
 * button offers what the server refuses. Pure: client components import it.
 */

/** Sent, but not yet in the call. */
export const KNOCKING_STATUSES: readonly MeetingStatus[] = ["scheduled", "joining", "waiting_admission"];

/**
 * Long enough for a host to notice the knock, short enough to replace a wedged join in the same call. The
 * worker's own deadline is six minutes.
 */
export const KNOCK_GRACE_MS = 3 * 60_000;

/** After Meet turned the bot away, or someone denied its knock. */
export const REFUSAL_COOLDOWN_MS = 2 * 60_000;

export type KnockBlock = {
  reason: "knocking" | "cooling_down";
  error: string;
  /** Whole seconds. */
  retryAfterSec: number;
};

type GuardFields = Pick<Meeting, "status" | "botId" | "botDispatchedAt" | "platform" | "failureCode">;

/**
 * Null when it may go ahead. A row without `botDispatchedAt` is never blocked: a button that always refused
 * would be worse.
 */
export function redispatchBlock(m: GuardFields, nowMs: number): KnockBlock | null {
  const sentMs = m.botDispatchedAt ? Date.parse(m.botDispatchedAt) : NaN;
  if (!Number.isFinite(sentMs)) return null;
  const age = nowMs - sentMs;

  if (m.botId && KNOCKING_STATUSES.includes(m.status) && age < KNOCK_GRACE_MS) {
    return {
      reason: "knocking",
      error:
        "The bot is already on its way in. Admit it from the meeting's waiting room " +
        "(in Google Meet: People, then Waiting to join). Sending another one now withdraws " +
        "its knock, and Meet stops letting in a bot that keeps knocking and withdrawing.",
      retryAfterSec: Math.ceil((KNOCK_GRACE_MS - age) / 1000),
    };
  }

  // Meet stops admitting a bot that is denied repeatedly, so a denied knock counts as a refusal.
  if (
    m.status === "failed" &&
    (m.failureCode === "join_blocked" || m.failureCode === "admission_denied") &&
    m.platform === "google_meet" &&
    age < REFUSAL_COOLDOWN_MS
  ) {
    const wait = Math.ceil((REFUSAL_COOLDOWN_MS - age) / 1000);
    return {
      reason: "cooling_down",
      error:
        m.failureCode === "admission_denied"
          ? `Someone in the call just denied the bot's request to join. Meet stops letting in a ` +
            `bot that is denied repeatedly, so wait ${wait} seconds, check with the host, then ` +
            "try once and admit it when it knocks."
          : `Google Meet just turned the bot away. Sending it straight back gets the same answer, ` +
            `so wait ${wait} seconds, check the call is still live, then try once and admit it ` +
            "when it knocks.",
      retryAfterSec: wait,
    };
  }

  return null;
}
