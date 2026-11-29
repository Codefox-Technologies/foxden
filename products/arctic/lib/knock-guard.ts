import type { Meeting, MeetingStatus } from "./types";

/**
 * When re-sending the bot makes things worse rather than better.
 *
 * Every re-send stops the bot that is there and starts a new one, so a bot
 * still in the waiting room has its knock withdrawn. Google Meet stops
 * accepting a visitor that keeps knocking and withdrawing: two
 * people pressed Retry eight times in under three minutes on a call that was
 * live, and from the third attempt on Meet answered every bot within seconds
 * with "You can't join this video call". This module is the one statement of
 * when to refuse instead, read by the dispatch path (web and MCP alike) and by
 * the meeting banner so it doesn't offer a button the server will refuse.
 *
 * Pure: no db, no server-only, so it is tested against plain objects and
 * imported by client components.
 */

/** States where a bot has been sent but is not yet in the call. */
export const KNOCKING_STATUSES: readonly MeetingStatus[] = ["scheduled", "joining", "waiting_admission"];

/**
 * How long a bot that hasn't got in yet is left alone. Meet's own admission
 * deadline in the worker is six minutes; three is long enough for a host to
 * notice the knock and short enough that a genuinely wedged join can still be
 * replaced the same call.
 */
export const KNOCK_GRACE_MS = 3 * 60_000;

/**
 * How long after Meet turned the bot away, or someone in the call denied its
 * knock, before another one is sent.
 */
export const REFUSAL_COOLDOWN_MS = 2 * 60_000;

export type KnockBlock = {
  reason: "knocking" | "cooling_down";
  error: string;
  /** Whole seconds until the block lifts. */
  retryAfterSec: number;
};

type GuardFields = Pick<Meeting, "status" | "botId" | "botDispatchedAt" | "platform" | "failureCode">;

/**
 * Null when a re-send may go ahead. Rows from before `botDispatchedAt` existed
 * carry no timestamp and are never blocked: an unknown age fails open, as a
 * button that always refused would be worse than the hammering it prevents.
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

  // A denied knock counts as much as a refusal: Meet stops admitting a bot
  // that is denied repeatedly, and a re-send knocks on the same "no".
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
