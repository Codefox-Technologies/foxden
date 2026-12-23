import { MEET_DENIED_CAUSE } from "./join/meet.js";
import {
  TEAMS_BAD_LINK_CAUSE,
  TEAMS_CAPTCHA_CAUSE,
  TEAMS_DENIED_CAUSE,
  TEAMS_LOBBY_TIMEOUT_CAUSE,
  TEAMS_NO_LOBBY_CAUSE,
  TEAMS_PREJOIN_TIMEOUT_CAUSE,
  TEAMS_SERVER_CAUSE,
  TEAMS_SESSION_EXPIRED_CAUSE,
  TEAMS_SIGNIN_CAUSE,
} from "./join/teams.js";
import {
  ZOOM_BAD_LINK_CAUSE,
  ZOOM_DENIED_CAUSE,
  ZOOM_ENDED_CAUSE,
  ZOOM_PASSCODE_CAUSE,
  ZOOM_PASSCODE_WRONG_CAUSE,
  ZOOM_PREJOIN_TIMEOUT_CAUSE,
  ZOOM_REGISTRATION_CAUSE,
  ZOOM_SERVER_CAUSE,
  ZOOM_SESSION_EXPIRED_CAUSE,
  ZOOM_SIGNIN_CAUSE,
  ZOOM_SIGNIN_FAILED_CAUSE,
  ZOOM_WAITING_ROOM_TIMEOUT_CAUSE,
  ZOOM_WEB_AUTH_CAUSE,
  ZOOM_WEB_CLIENT_CAUSE,
} from "./join/zoom.js";

/**
 * Every member is a branch that exists today: add one only beside the branch that raises it; anything we
 * cannot name is `unknown`. The app mirrors this union in `lib/types.ts` (`MeetingFailureCode`).
 */
export const BOT_FAILURE_CODES = [
  /** The bot's own sign-in died: Google's re-verification wall, or an expired or refused Zoom sign-in. */
  "auth_expired",
  /**
   * The meeting's policy will not take this bot: no guests, registration, a passcode, no browser client, a
   * captcha, no Teams lobby.
   */
  "join_blocked",
  "admission_denied",
  "admission_timeout",
  /** The platform rejected the link, or the meeting was over or never started. */
  "bad_link",
  "prejoin_timeout",
  "platform_error",
  "capture_failed",
  "unknown",
] as const;

export type BotFailureCode = (typeof BOT_FAILURE_CODES)[number];

/** The join modules throw these verbatim. */
const BY_CAUSE = new Map<string, BotFailureCode>([
  [ZOOM_SESSION_EXPIRED_CAUSE, "auth_expired"],
  [ZOOM_SIGNIN_FAILED_CAUSE, "auth_expired"],
  [ZOOM_SIGNIN_CAUSE, "join_blocked"],
  [ZOOM_REGISTRATION_CAUSE, "join_blocked"],
  [ZOOM_PASSCODE_CAUSE, "join_blocked"],
  [ZOOM_PASSCODE_WRONG_CAUSE, "join_blocked"],
  [ZOOM_WEB_AUTH_CAUSE, "join_blocked"],
  [ZOOM_WEB_CLIENT_CAUSE, "join_blocked"],
  [ZOOM_DENIED_CAUSE, "admission_denied"],
  [ZOOM_WAITING_ROOM_TIMEOUT_CAUSE, "admission_timeout"],
  [ZOOM_BAD_LINK_CAUSE, "bad_link"],
  [ZOOM_ENDED_CAUSE, "bad_link"],
  [ZOOM_PREJOIN_TIMEOUT_CAUSE, "prejoin_timeout"],
  [ZOOM_SERVER_CAUSE, "platform_error"],
  [TEAMS_SESSION_EXPIRED_CAUSE, "auth_expired"],
  [TEAMS_SIGNIN_CAUSE, "join_blocked"],
  [TEAMS_CAPTCHA_CAUSE, "join_blocked"],
  [TEAMS_DENIED_CAUSE, "admission_denied"],
  [TEAMS_LOBBY_TIMEOUT_CAUSE, "admission_timeout"],
  // Never reached the lobby or the call: most likely a policy that blocks detected bots. Changed lobby wording
  // lands here too, which the join screenshot tells apart.
  [TEAMS_NO_LOBBY_CAUSE, "join_blocked"],
  [TEAMS_BAD_LINK_CAUSE, "bad_link"],
  [TEAMS_PREJOIN_TIMEOUT_CAUSE, "prejoin_timeout"],
  [TEAMS_SERVER_CAUSE, "platform_error"],
  [MEET_DENIED_CAUSE, "admission_denied"],
]);

/**
 * Meet's messages are built from the page's own words, so match their stable openings. Keep these in step with
 * `join/meet.ts`, `join/meetSignInWall.ts` and the app's `lib/meeting-connection-ui.ts`.
 */
const MEET_PATTERNS: ReadonlyArray<readonly [RegExp, BotFailureCode]> = [
  [/^Google is asking the bot account to sign in again\b/i, "auth_expired"],
  [/^Google Meet rejected the link\b/i, "bad_link"],
  [/wouldn['’]t let the bot in/i, "join_blocked"],
  [/^Timed out in the Meet waiting room\b/i, "admission_timeout"],
  [/^Timed out before a Meet join control appeared\b/i, "prejoin_timeout"],
];

/** Call it on the raw message, before `worker/index.ts` clamps it to 300 characters. */
export function classifyJoinFailure(message: string): BotFailureCode {
  const text = message.trim();
  const exact = BY_CAUSE.get(text);
  if (exact) return exact;
  for (const [pattern, code] of MEET_PATTERNS) if (pattern.test(text)) return code;
  return "unknown";
}
