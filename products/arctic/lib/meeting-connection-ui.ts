import type { Platform } from "./types";

/**
 * Matches the head of the worker's message, because a reason is cut at 300 characters and its tail never
 * arrives. The older markers still count. A bad link ("Google Meet rejected the link") is not a refusal: it
 * must not send the user to reconnect the account.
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

export function needsGoogleBotConnection(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return isMeetRefusal(platform, failureReason);
}

/**
 * Meet shows one text for an ended call, an unanswered knock and a signed-out bot. The app knows whether the
 * bot is signed in, so it leads with that only when it applies. When the worker itself saw the bot signed out,
 * that outranks the account's state now, which can still read as connected on revoked cookies.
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

export function isTeamsLobbyTimeout(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    platform === "teams" &&
    /^Timed out in the Teams lobby\b/i.test(failureReason?.trim() ?? "")
  );
}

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
 * The worker's own deadline, or Meet withdrawing a knock nobody answered. Must match how both messages open
 * (bot-service join/meet.ts).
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
 * Missing or wrong. Must match how ZOOM_PASSCODE_CAUSE and ZOOM_PASSCODE_WRONG_CAUSE open (bot-service
 * zoom.ts).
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

/** The host's Zoom account does not admit guests from a browser. */
export function isZoomSignInRequired(
  platform: Platform,
  failureReason: string | null | undefined,
): boolean {
  return (
    platform === "zoom" && /^Zoom sent .+ to its sign-in page\b/i.test(failureReason?.trim() ?? "")
  );
}

/**
 * A meeting for signed-in people only, or an expired Microsoft session. Must match how TEAMS_SIGNIN_CAUSE and
 * TEAMS_SESSION_EXPIRED_CAUSE open (bot-service teams.ts).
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

/** Signing the bot in is admin-only, so a member is told who can help instead of getting a button that refuses. */
export function botSignInMemberHint(platform: Platform): string {
  if (platform === "zoom") {
    return "Only a manager can sign the bot into Zoom. Ask one to, or ask the host to let guests join.";
  }
  if (platform === "teams") {
    return "Only a manager can sign the bot into Teams. Ask one to, or ask the organizer's Teams admin to let guests join.";
  }
  return "Only a manager can sign the bot's Google account in. Ask one to, then try again.";
}

/** The one failure that is the host's to fix, so it reads as a warning with a "try again". */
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

export function showDisconnectedGoogleBotWarning(
  platform: Platform,
  botConnected: boolean | null,
): boolean {
  return (
    botConnected === false &&
    (platform === "google_meet" || platform === "unknown")
  );
}
