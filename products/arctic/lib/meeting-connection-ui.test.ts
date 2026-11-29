import { describe, expect, it } from "vitest";
import {
  isHostAdmissionTimeout,
  isMeetWaitingRoomTimeout,
  isTeamsLobbyTimeout,
  isZoomWaitingRoomTimeout,
  isMeetRefusal,
  meetRefusalMessage,
  needsGoogleBotConnection,
  showDisconnectedGoogleBotWarning,
} from "./meeting-connection-ui";

describe("meeting failure UI", () => {
  it("never offers the Google connection CTA for a Teams failure", () => {
    expect(
      needsGoogleBotConnection(
        "teams",
        "Anonymous join is blocked. Connect bot account before retrying.",
      ),
    ).toBe(false);
  });

  it("offers the Google connection CTA for the known Meet auth failures", () => {
    expect(needsGoogleBotConnection("google_meet", "Anonymous join is blocked")).toBe(true);
    expect(needsGoogleBotConnection("google_meet", "Connect bot account before retrying")).toBe(
      true,
    );
  });

  it("classifies only the Teams lobby timeout as a lobby timeout", () => {
    const timeout = "Timed out in the Teams lobby after 180 seconds";

    expect(isTeamsLobbyTimeout("teams", timeout)).toBe(true);
    expect(isTeamsLobbyTimeout("google_meet", timeout)).toBe(false);
    expect(isTeamsLobbyTimeout("teams", "Timed out while joining the Teams call")).toBe(false);
  });
});

describe("Zoom waiting-room timeout", () => {
  const timeout = "Timed out in the Zoom waiting room: nobody admitted the bot.";

  it("classifies only the Zoom waiting-room timeout", () => {
    expect(isZoomWaitingRoomTimeout("zoom", timeout)).toBe(true);
    expect(isZoomWaitingRoomTimeout("teams", timeout)).toBe(false);
    expect(isZoomWaitingRoomTimeout("zoom", "Zoom rejected the meeting link")).toBe(false);
  });

  it("never offers the Google connection CTA for a Zoom failure", () => {
    expect(needsGoogleBotConnection("zoom", "Connect bot account before retrying")).toBe(false);
  });

  it("is a host-admission timeout, alongside the Teams lobby one", () => {
    expect(isHostAdmissionTimeout("zoom", timeout)).toBe(true);
    expect(isHostAdmissionTimeout("teams", "Timed out in the Teams lobby — nobody admitted it")).toBe(
      true,
    );
    expect(isHostAdmissionTimeout("zoom", "Zoom returned a server error")).toBe(false);
    expect(isHostAdmissionTimeout("google_meet", timeout)).toBe(false);
  });
});

describe("Meet waiting-room timeout", () => {
  it("is a host-admission timeout, whether the worker or Meet gave up on the knock", () => {
    for (const reason of [
      "Timed out in the Meet waiting room: the host never admitted the bot.",
      "Timed out in the Meet waiting room: nobody answered the bot's request to join, so Meet withdrew it.",
    ]) {
      expect(isMeetWaitingRoomTimeout("google_meet", reason)).toBe(true);
      expect(isHostAdmissionTimeout("google_meet", reason)).toBe(true);
      expect(isHostAdmissionTimeout("zoom", reason)).toBe(false);
      expect(needsGoogleBotConnection("google_meet", reason)).toBe(false);
    }
  });

  it("is not the green room failing to render", () => {
    expect(
      isHostAdmissionTimeout(
        "google_meet",
        "Timed out before a Meet join control appeared: the green room never rendered.",
      ),
    ).toBe(false);
  });
});

describe("manual meeting connection warning", () => {
  it("hides the disconnected Google warning for Teams", () => {
    expect(showDisconnectedGoogleBotWarning("teams", false)).toBe(false);
  });

  it("shows the disconnected Google warning for Meet and an unknown link", () => {
    expect(showDisconnectedGoogleBotWarning("google_meet", false)).toBe(true);
    expect(showDisconnectedGoogleBotWarning("unknown", false)).toBe(true);
  });

  it("stays hidden while connection state is connected or unresolved", () => {
    expect(showDisconnectedGoogleBotWarning("google_meet", true)).toBe(false);
    expect(showDisconnectedGoogleBotWarning("google_meet", null)).toBe(false);
  });
});

describe("Meet refusal", () => {
  const refusal =
    'Google Meet wouldn\'t let the bot in ("You can\'t join this video call"). The meeting may have already ended';

  it("is recognised from the head of the message, so the worker's 300-char clamp can't hide it", () => {
    expect(isMeetRefusal("google_meet", refusal)).toBe(true);
    expect(needsGoogleBotConnection("google_meet", refusal)).toBe(true);
    expect(isMeetRefusal("google_meet", refusal.replace("'t", "’t"))).toBe(true);
  });

  it("is never a knock someone denied: a sign-in would not have helped", () => {
    const denied =
      "Someone in the Google Meet call denied the bot's request to join. If that was a mistake, wait a couple of minutes, send it once more and admit it when it knocks.";
    expect(isMeetRefusal("google_meet", denied)).toBe(false);
    expect(needsGoogleBotConnection("google_meet", denied)).toBe(false);
    expect(isHostAdmissionTimeout("google_meet", denied)).toBe(false);
  });

  it("is never a bad link, and never another platform", () => {
    expect(
      isMeetRefusal("google_meet", 'Google Meet rejected the link ("Check your meeting code").'),
    ).toBe(false);
    expect(isMeetRefusal("teams", refusal)).toBe(false);
  });

  it("names the sign-in only when the bot account is known to be disconnected", () => {
    expect(meetRefusalMessage(false)).toMatch(/isn't signed in/);
    expect(meetRefusalMessage(true)).not.toMatch(/sign/i);
    expect(meetRefusalMessage(null)).toMatch(/bot account is connected/);
  });

  it("says the account was signed out when the worker saw it, whatever the account says now", () => {
    const signedOut =
      'Google Meet wouldn\'t let the bot in ("You can\'t join this video call"). The notetaker\'s Google account is signed out';
    expect(isMeetRefusal("google_meet", signedOut)).toBe(true);
    for (const connected of [true, false, null]) {
      const message = meetRefusalMessage(connected, signedOut);
      expect(message).toMatch(/signed out/);
      expect(message).toMatch(/account menu's Connect item/);
      expect(message).not.toMatch(/may have ended/);
    }
    expect(meetRefusalMessage(true, refusal)).toBe(meetRefusalMessage(true));
  });
});

describe("Zoom passcode and sign-in failures", () => {
  it("offers the passcode box for a missing or rejected passcode, on Zoom only", async () => {
    const { isZoomPasscodeFailure } = await import("./meeting-connection-ui");
    expect(isZoomPasscodeFailure("zoom", "Zoom asked for a meeting passcode the link did not carry. Enter…")).toBe(true);
    expect(isZoomPasscodeFailure("zoom", "Zoom rejected the meeting passcode. Check the passcode…")).toBe(true);
    expect(isZoomPasscodeFailure("teams", "Zoom rejected the meeting passcode.")).toBe(false);
    expect(isZoomPasscodeFailure("zoom", "Timed out in the Zoom waiting room — nobody admitted…")).toBe(false);
  });

  it("recognises the host's authenticated-users-only setting", async () => {
    const { isZoomSignInRequired } = await import("./meeting-connection-ui");
    expect(isZoomSignInRequired("zoom", "Zoom sent Arctic Notetaker to its sign-in page: this meeting…")).toBe(true);
    expect(
      isZoomSignInRequired("zoom", "Zoom sent Arctic Notetaker to its sign-in page even though its Zoom account is connected…"),
    ).toBe(true);
    expect(isZoomSignInRequired("zoom", "Zoom rejected the meeting link.")).toBe(false);
  });

  it("recognises both Teams sign-in causes, and nothing else on Teams", async () => {
    const { isTeamsSignInRequired } = await import("./meeting-connection-ui");
    expect(
      isTeamsSignInRequired("teams", "This Teams meeting requires participants to sign in, but the notetaker…"),
    ).toBe(true);
    expect(
      isTeamsSignInRequired("teams", "Teams sent the notetaker to Microsoft's sign-in page although its Microsoft…"),
    ).toBe(true);
    expect(isTeamsSignInRequired("teams", "Timed out in the Teams lobby: nobody admitted the notetaker.")).toBe(false);
    expect(isTeamsSignInRequired("zoom", "Teams sent the notetaker to Microsoft's sign-in page")).toBe(false);
  });

  it("points a member at a manager and the host, not the managers only Connect page", async () => {
    const { botSignInMemberHint } = await import("./meeting-connection-ui");
    expect(botSignInMemberHint("zoom")).toMatch(/manager.*Zoom.*host/);
    expect(botSignInMemberHint("google_meet")).toMatch(/manager.*Google/);
    expect(botSignInMemberHint("zoom")).not.toMatch(/Connect page/);
    expect(botSignInMemberHint("teams")).toMatch(/manager.*Teams/);
    expect(botSignInMemberHint("teams")).not.toMatch(/Connect page/);
  });
});
