import type { Platform } from "./types";

/**
 * Whether Google Meet turned the bot away at the door. Matches the HEAD of the
 * worker's refusal message ("wouldn't let the bot in") as well as the older
 * "anonymous join is blocked" / "Connect bot account" markers: the worker clamps
 * a failure reason to 300 characters, and the refusal message is longer than
 * that, so anything keyed on its tail silently stops matching in production.
 * A bad-link failure ("Google Meet rejected the link") is deliberately NOT a
 * refusal — it must not send the user to re-connect the account.
 */
export function isMeetRefusal(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    platform === "google_meet" &&
    /wouldn['’]t let the bot in|anonymous join is blocked|Connect bot account/i.test(
      failureReason?.trim() ?? "",
    )
  );
}

/** Whether a failed meeting should offer the Google bot-account sign-in CTA. */
export function needsGoogleBotConnection(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return isMeetRefusal(platform, failureReason);
}

/**
 * The human-readable explanation of a Meet refusal. Meet shows one string for an
 * ended call, an un-admitted knock and a signed-out bot on a domain-locked
 * meeting, so the page can't tell which it was — but the app knows whether the
 * bot account is signed in, and that is the one cause the user can fix from
 * here. Lead with it when it applies; don't mention it when it can't.
 *
 * When the worker itself saw the bot signed out (Meet asked it for a guest
 * name; bot-service join/meet.ts meetBlockedMessage), that outranks the
 * account's state now: the session can be reconnected since, or still read as
 * connected from cookies Google has already revoked.
 */
export function meetRefusalMessage(
  botConnected: boolean | null,
  failureReason?: string | null,
): string {
  if (/Google account is signed out/i.test(failureReason ?? "")) {
    return (
      "The notetaker's Google account was signed out, so Meet treated the bot " +
      "as a guest and refused it. A manager can reconnect it from the account " +
      "menu's Connect item, then try again."
    );
  }
  if (botConnected === false) {
    return (
      "The bot's Google account isn't signed in, and this host only admits " +
      "signed-in participants. Sign the bot in, then try again."
    );
  }
  if (botConnected === true) {
    return (
      "Google Meet turned the bot away. The call may have ended, or the bot has " +
      "knocked and been withdrawn or denied several times, after which Meet " +
      "refuses it for a while. Check the meeting is still live, wait a couple " +
      "of minutes, try once, and admit the bot when it knocks."
    );
  }
  return (
    "Google Meet turned the bot away. The call may have ended, the bot's Google " +
    "account isn't signed in, or the bot has knocked and been withdrawn or " +
    "denied several times, after which Meet refuses it for a while. Check the " +
    "meeting is still live and the bot account is connected, wait a couple of " +
    "minutes, then try once."
  );
}

/** Whether a failure is the actionable Teams lobby timeout rather than a generic join error. */
export function isTeamsLobbyTimeout(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    platform === "teams" &&
    /^Timed out in the Teams lobby\b/i.test(failureReason?.trim() ?? "")
  );
}

/** Whether a failure is the actionable Zoom waiting-room timeout. */
export function isZoomWaitingRoomTimeout(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    platform === "zoom" &&
    /^Timed out in the Zoom waiting room\b/i.test(failureReason?.trim() ?? "")
  );
}

/**
 * Whether nobody admitted the bot from the Meet waiting room: the worker's own
 * deadline, or Meet withdrawing a knock nobody answered. Both open with this
 * head (bot-service join/meet.ts, pinned by its meetAdmission test).
 */
export function isMeetWaitingRoomTimeout(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    platform === "google_meet" &&
    /^Timed out in the Meet waiting room\b/i.test(failureReason?.trim() ?? "")
  );
}

/**
 * Whether Zoom stopped the join on its passcode — missing or wrong. The one
 * Zoom failure the user can fix from this page, by typing the passcode in.
 * Keyed on the openings of ZOOM_PASSCODE_CAUSE / ZOOM_PASSCODE_WRONG_CAUSE
 * (bot-service zoom.ts), which its contract test pins.
 */
export function isZoomPasscodeFailure(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    platform === "zoom" &&
    /^Zoom (asked for a|rejected the) meeting passcode\b/i.test(failureReason?.trim() ?? "")
  );
}

/** Whether the host's Zoom account only admits signed-in users from a browser. */
export function isZoomSignInRequired(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    platform === "zoom" && /^Zoom sent .+ to its sign-in page\b/i.test(failureReason?.trim() ?? "")
  );
}

/**
 * Whether Teams stopped the join on Microsoft's sign-in: a meeting that only
 * admits signed-in participants (guest join), or a connected Microsoft account
 * whose session expired. Keyed on the openings of TEAMS_SIGNIN_CAUSE /
 * TEAMS_SESSION_EXPIRED_CAUSE (bot-service teams.ts), which its test pins.
 */
export function isTeamsSignInRequired(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    platform === "teams" &&
    /^(This Teams meeting requires participants to sign in|Teams sent .+ to Microsoft's sign-in page)\b/i.test(
      failureReason?.trim() ?? "",
    )
  );
}

/**
 * What a member reads where an admin gets the sign-in button. Signing the bot
 * in is admin-only (`POST /api/connect` 403s anyone else), so the button would
 * be a dead end — the member's real moves are the host and an admin.
 */
export function botSignInMemberHint(platform: Platform): string {
  if (platform === "zoom") {
    return "Only a manager can sign the bot into Zoom. Ask one to, or ask the host to let guests join.";
  }
  if (platform === "teams") {
    return "Only a manager can sign the bot into Teams. Ask one to, or ask the organizer's Teams admin to let guests join.";
  }
  return "Only a manager can sign the bot's Google account in. Ask one to, then try again.";
}

/**
 * Whether nobody admitted the bot — the one failure that is the HOST's to fix
 * rather than the user's. It reads as a warning with a "try again", not as the
 * red "couldn't join" every other failure gets.
 */
export function isHostAdmissionTimeout(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    isTeamsLobbyTimeout(platform, failureReason) ||
    isZoomWaitingRoomTimeout(platform, failureReason) ||
    isMeetWaitingRoomTimeout(platform, failureReason)
  );
}

/** Whether the manual-meeting dialog should warn about a disconnected Google bot account. */
export function showDisconnectedGoogleBotWarning(
  platform: Platform,
  botConnected: boolean | null,
): boolean {
  return (
    botConnected === false &&
    (platform === "google_meet" || platform === "unknown")
  );
}
