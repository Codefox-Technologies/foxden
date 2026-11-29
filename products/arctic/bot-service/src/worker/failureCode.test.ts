import { describe, expect, it } from "vitest";
import { MEET_DENIED_CAUSE, MEET_REQUEST_TIMEOUT_CAUSE, meetBlockedMessage } from "./join/meet.js";
import {
  TEAMS_JOIN_FAILURE_REASONS,
  TEAMS_LOBBY_TIMEOUT_CAUSE,
  TEAMS_NO_LOBBY_CAUSE,
} from "./join/teams.js";
import {
  ZOOM_JOIN_FAILURE_REASONS,
  ZOOM_SESSION_EXPIRED_CAUSE,
  ZOOM_SIGNIN_FAILED_CAUSE,
  ZOOM_WEB_AUTH_CAUSE,
} from "./join/zoom.js";
import { BOT_FAILURE_CODES, classifyJoinFailure } from "./failureCode.js";

/**
 * The taxonomy is only worth having if it is exhaustive over the causes the
 * code actually raises. These tests are the gate: a new cause constant that
 * nobody classified shows up here as an `unknown`, not as a mystery in the
 * failure report six weeks later.
 */
describe("classifyJoinFailure", () => {
  it("classifies every Zoom cause the join module can throw", () => {
    for (const cause of ZOOM_JOIN_FAILURE_REASONS) {
      expect(classifyJoinFailure(cause), cause.slice(0, 60)).not.toBe("unknown");
    }
  });

  it("classifies every Teams cause the join module can throw", () => {
    for (const cause of TEAMS_JOIN_FAILURE_REASONS) {
      expect(classifyJoinFailure(cause), cause.slice(0, 60)).not.toBe("unknown");
    }
  });

  it("separates a Teams lobby nobody answered from a lobby Teams never offered", () => {
    expect(classifyJoinFailure(TEAMS_LOBBY_TIMEOUT_CAUSE)).toBe("admission_timeout");
    expect(classifyJoinFailure(TEAMS_NO_LOBBY_CAUSE)).toBe("join_blocked");
  });

  it("separates an expired bot session from a meeting that refuses guests", () => {
    // All three Zoom causes open with "Zoom sent the notetaker to its sign-in
    // page"; only the host's setting is a meeting refusal. The other two are the
    // bot's own account (an expired session, or configured credentials Zoom
    // would not take), fixed on our side.
    expect(
      ZOOM_JOIN_FAILURE_REASONS.filter((c) =>
        c.startsWith("Zoom sent the notetaker to its sign-in page"),
      ),
    ).toHaveLength(3);
    expect(classifyJoinFailure(ZOOM_SESSION_EXPIRED_CAUSE)).toBe("auth_expired");
    expect(classifyJoinFailure(ZOOM_SIGNIN_FAILED_CAUSE)).toBe("auth_expired");
    expect(classifyJoinFailure(ZOOM_WEB_AUTH_CAUSE)).toBe("join_blocked");
  });

  // Meet builds its messages from the page's own words (join/meet.ts:194,205,286;
  // join/meetSignInWall.ts signInWallReason), so these are the shapes as thrown.
  it.each([
    [
      "Google is asking the bot account to sign in again (a security re-verification, not a Meet refusal). Re-authenticate it via app → Settings → Connect bot account, then send the bot back in.",
      "auth_expired",
    ],
    [
      'Google Meet rejected the link ("Check your meeting code"). Double-check the meeting link or code.',
      "bad_link",
    ],
    [
      'Google Meet wouldn’t let the bot in ("You can’t join this call"). The meeting may have already ended: Meet shows the same message for an ended call as for a refusal.',
      "join_blocked",
    ],
    [
      "Timed out in the Meet waiting room: the host never admitted the bot.",
      "admission_timeout",
    ],
    [
      "Timed out before a Meet join control appeared: the green room never rendered. See the join screenshot in the debug directory.",
      "prejoin_timeout",
    ],
  ])("classifies the Meet message %#", (message, code) => {
    expect(classifyJoinFailure(message)).toBe(code);
  });

  it("files a Meet knock someone said no to as a denial, not a refusal", () => {
    expect(classifyJoinFailure(MEET_DENIED_CAUSE)).toBe("admission_denied");
    expect(classifyJoinFailure(MEET_REQUEST_TIMEOUT_CAUSE)).toBe("admission_timeout");
  });

  it("keeps a refusal from a signed-out bot a refusal", () => {
    expect(classifyJoinFailure(meetBlockedMessage("You can't join this video call", null, true))).toBe(
      "join_blocked"
    );
  });

  it("keeps a refusal that carries Meet's device flag a refusal", () => {
    const flagged = meetBlockedMessage("You can't join this video call", 2);
    expect(flagged).toContain("device flag 2");
    expect(classifyJoinFailure(flagged)).toBe("join_blocked");
    expect(classifyJoinFailure(flagged.slice(0, 300))).toBe("join_blocked");
    expect(classifyJoinFailure(meetBlockedMessage("Check your meeting code", 2))).toBe("bad_link");
  });

  it("falls back to unknown rather than guessing", () => {
    expect(classifyJoinFailure("page.goto: net::ERR_ABORTED")).toBe("unknown");
  });

  it("keeps the codes a closed, unique set", () => {
    expect(new Set(BOT_FAILURE_CODES).size).toBe(BOT_FAILURE_CODES.length);
  });
});
