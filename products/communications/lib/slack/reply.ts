import { mentionsAnyone, slackToVisitorText } from "./text";

// What a thread reply becomes (spec §5.4's "Reply or note" row, and the rows around it that need no database).
//
// Separated from the worker because this is the decision a visitor feels: whether what a staff member typed in
// Slack reaches them at all. The worker owns the parts that need rows — the author's identity, who holds the
// conversation, the send itself — and calls this for the rest.

/** The inbox's `thread_replies` setting: what an unprefixed message means in this thread. */
export type ThreadReplyMode = "off" | "visitor" | "note";

/** 15 minutes (§5.4). Beyond it Culpeo or the worker was down, and the visitor has moved on. */
export const SLACK_REPLY_LATE_AFTER_MS = 15 * 60 * 1000;

/** The inbox's own rule, applied after conversion so the visitor's copy is what is measured. */
export const SLACK_REPLY_MAX_CHARACTERS = 10_000;

export type SlackReplyPlan =
  | { outcome: "reply"; body: string }
  | { outcome: "note"; body: string; reason: "prefixed" | "mode" | "mention" | "late" }
  | { outcome: "refused"; reason: SlackRefusal; words: string };

export type SlackRefusal = "replies_off" | "has_files" | "empty" | "too_long";

/**
 * Slack's `ts` is seconds with microseconds after the dot. Returned as a Date so lateness is one comparison the
 * caller can make against its own clock rather than a duration computed in two places.
 */
export function slackTsDate(ts: string): Date | null {
  const seconds = Number.parseFloat(ts);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
}

/**
 * How late a message was, in the words the notice reads ("2 hours", "20 minutes").
 *
 * Rounded down to a whole unit on purpose: the number is there to tell somebody whether their reply is still worth
 * resending, and "1 hour" serves that where "67.4 minutes" only looks precise. Below a minute it says "a moment",
 * since a message that crossed the late line by seconds is not usefully described in numbers.
 */
export function latenessWords(ts: string, now: number = Date.now()): string | null {
  const at = slackTsDate(ts);
  if (!at) return null;
  const minutes = Math.floor((now - at.getTime()) / 60_000);
  if (minutes < 1) return "a moment";
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

const PREFIX = /^\s*(note|reply)\s*:\s*/i;

/**
 * What this message becomes, or why the visitor will not see it.
 *
 * The prefix rule is per mode and deliberately asymmetric (§13): in `visitor` mode an unprefixed message goes to
 * the customer and `note:` keeps it in, because that is the common case on a phone; in `note` mode nothing reaches
 * a customer unless it says `reply:`, which is the mode an operator picks when the channel is wider than the people
 * who answer.
 *
 * A mention always wins over both. Someone writing "@ana can you check this" is talking to Ana, and relaying it to
 * a customer is the one mistake in this table that cannot be taken back.
 *
 * Lateness does not refuse — it keeps the text as a note, so the work is not lost, and tells the author it was not
 * sent. `files` and length do refuse, because there is nothing useful to keep.
 */
export function planSlackReply(input: {
  raw: string;
  mode: ThreadReplyMode;
  hasFiles: boolean;
  late: boolean;
}): SlackReplyPlan {
  if (input.mode === "off") {
    return { outcome: "refused", reason: "replies_off", words: "Not sent. Replying from Slack is turned off for this inbox." };
  }
  // Before anything else: a file's text is not relayed either, so there is nothing to convert or keep.
  if (input.hasFiles) {
    return { outcome: "refused", reason: "has_files", words: "Not sent. Files can't be sent from Slack; attach them in Culpeo." };
  }

  const prefix = PREFIX.exec(input.raw);
  const keyword = prefix?.[1]?.toLowerCase();
  const stripped = prefix ? input.raw.slice(prefix[0].length) : input.raw;

  const body = slackToVisitorText(stripped);
  if (!body) {
    return { outcome: "refused", reason: "empty", words: "Not sent. The message was empty once Slack's formatting was removed." };
  }
  if (body.length > SLACK_REPLY_MAX_CHARACTERS) {
    return { outcome: "refused", reason: "too_long", words: `Not sent. Replies can be up to ${SLACK_REPLY_MAX_CHARACTERS.toLocaleString("en-GB")} characters.` };
  }

  // The mention check reads the raw text, including a stripped prefix's remainder: "reply: @ana ..." is still
  // someone talking to Ana.
  if (mentionsAnyone(input.raw)) return { outcome: "note", body, reason: "mention" };
  if (input.late) return { outcome: "note", body, reason: "late" };
  if (keyword === "note") return { outcome: "note", body, reason: "prefixed" };
  if (keyword === "reply") return { outcome: "reply", body };
  return input.mode === "visitor" ? { outcome: "reply", body } : { outcome: "note", body, reason: "mode" };
}
