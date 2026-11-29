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
 * Why a meeting ended without a recording, as a queryable value.
 *
 * Until this existed the only record of a failure was the prose the worker
 * threw — clamped to 300 characters, shown in the app's failure banner, and
 * impossible to count. "15% of meetings fail" could not be decomposed into
 * anything actionable.
 *
 * Every member is a branch that exists TODAY. Nothing here is anticipatory: a
 * failure we cannot yet name lands in `unknown`, and that bucket shrinking is
 * how the taxonomy earns its keep. Add a member only alongside the branch that
 * raises it.
 *
 * The app mirrors this union in `lib/types.ts` (`MeetingFailureCode`) the way
 * `BotSpec.visibility` mirrors `Visibility` — bot-service is its own deployable
 * and imports nothing from the app.
 */
export const BOT_FAILURE_CODES = [
  /** The bot's own session died: Google's re-verification wall, an expired or refused Zoom sign-in. */
  "auth_expired",
  /** The meeting's policy will not take this bot: no anonymous guests, registration, passcode, browser client disabled, captcha, Teams never offering a lobby. */
  "join_blocked",
  /** A human looked at the knock and said no. */
  "admission_denied",
  /** Nobody admitted the bot before the join deadline. */
  "admission_timeout",
  /** The platform rejected the link, or the meeting was over / never started. */
  "bad_link",
  /** The join screen never rendered — the bot never got as far as a join control. */
  "prejoin_timeout",
  /** The meeting platform itself returned a server error. */
  "platform_error",
  /** The bot was IN the call and the worker then died. */
  "capture_failed",
  /** A pre-join failure this classifier does not recognise. Drive it to zero. */
  "unknown",
] as const;

export type BotFailureCode = (typeof BOT_FAILURE_CODES)[number];

/** Exact cause constants, which the join modules throw verbatim. */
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
  // Asked to join, never reached the lobby or the call: most likely an admin
  // policy that blocks detected bots. Lobby-text drift lands here too, which
  // the join screenshot tells apart.
  [TEAMS_NO_LOBBY_CAUSE, "join_blocked"],
  [TEAMS_BAD_LINK_CAUSE, "bad_link"],
  [TEAMS_PREJOIN_TIMEOUT_CAUSE, "prejoin_timeout"],
  [TEAMS_SERVER_CAUSE, "platform_error"],
  [MEET_DENIED_CAUSE, "admission_denied"],
]);

/**
 * Meet composes most of its messages from the page's own words, so there is no
 * constant to compare against, only the stable heads the app already matches on
 * (`lib/meeting-connection-ui.ts`). Keep these in step with the throw sites in
 * `join/meet.ts` and the wall text in `join/meetSignInWall.ts`.
 */
const MEET_PATTERNS: ReadonlyArray<readonly [RegExp, BotFailureCode]> = [
  [/^Google is asking the bot account to sign in again\b/i, "auth_expired"],
  [/^Google Meet rejected the link\b/i, "bad_link"],
  [/wouldn['’]t let the bot in/i, "join_blocked"],
  [/^Timed out in the Meet waiting room\b/i, "admission_timeout"],
  [/^Timed out before a Meet join control appeared\b/i, "prejoin_timeout"],
];

/**
 * Classify a pre-join failure by the message the join module threw.
 *
 * Called on the RAW message, before `worker/index.ts` clamps it to 300
 * characters — that clamp is exactly what silently broke the app's
 * `isMeetRefusal` match once already, and a classifier keyed on a truncated
 * string would inherit the same bug.
 */
export function classifyJoinFailure(message: string): BotFailureCode {
  const text = message.trim();
  const exact = BY_CAUSE.get(text);
  if (exact) return exact;
  for (const [pattern, code] of MEET_PATTERNS) if (pattern.test(text)) return code;
  return "unknown";
}
