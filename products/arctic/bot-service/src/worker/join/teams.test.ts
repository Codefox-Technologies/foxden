// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";
import {
  domClickVerifiedTeamsJoin,
  teamsJoinTimeoutCause,
  teamsNameReady,
  teamsShouldFallBackToGuest,
  TEAMS_JOIN_FAILURE_REASONS,
  TEAMS_LOBBY_TIMEOUT_CAUSE,
  TEAMS_NO_LOBBY_CAUSE,
  TEAMS_PREJOIN_TIMEOUT_CAUSE,
  TEAMS_SESSION_EXPIRED_CAUSE,
  TEAMS_SIGNIN_CAUSE,
  teams,
} from "./teams.js";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("Teams refusal-string contract", () => {
  it("never offers the Google account remedy for a Teams failure", () => {
    for (const reason of TEAMS_JOIN_FAILURE_REASONS) {
      expect(reason).not.toMatch(/anonymous join is blocked|Connect bot account/i);
      expect(reason.length).toBeLessThanOrEqual(300);
    }
  });

  it("pins the lobby-timeout prefix consumed by MeetingView", () => {
    expect(TEAMS_LOBBY_TIMEOUT_CAUSE).toMatch(/^Timed out in the Teams lobby\b/);
  });

  it("keeps the no-lobby cause out of the host-admission warning", () => {
    // MeetingView reads the lobby prefix as "nobody admitted the bot"; a bot
    // that never reached the lobby must not send the user to an organizer.
    expect(TEAMS_NO_LOBBY_CAUSE).not.toMatch(/^Timed out in the Teams lobby\b/);
  });

  it("writes user-facing causes without em dashes (AGENTS.md)", () => {
    for (const reason of TEAMS_JOIN_FAILURE_REASONS) {
      expect(reason).not.toContain("\u2014");
    }
  });
});

describe("teamsShouldFallBackToGuest", () => {
  const meeting = "https://teams.microsoft.com/v2/?meetingjoin=true#/l/meetup-join/x/0";
  it("retries a signed-in join as the guest once, on the sign-in-to-join modal", () => {
    expect(teamsShouldFallBackToGuest(true, false, "you need to be signed in", meeting)).toBe(true);
    expect(teamsShouldFallBackToGuest(true, true, "you need to be signed in", meeting)).toBe(false);
  });
  it("leaves guest joins and other sign-in walls failing as before", () => {
    expect(teamsShouldFallBackToGuest(false, false, "you need to be signed in", meeting)).toBe(false);
    expect(teamsShouldFallBackToGuest(true, false, "Microsoft sign-in form", meeting)).toBe(false);
    expect(teamsShouldFallBackToGuest(true, false, "Due to org policy, you need to sign in", meeting)).toBe(false);
  });
  it("never on Microsoft's sign-in page, where the session really is gone", () => {
    expect(
      teamsShouldFallBackToGuest(true, false, "you need to be signed in", "https://login.microsoftonline.com/common/oauth2"),
    ).toBe(false);
  });
});

describe("teamsNameReady", () => {
  it("requires the disclosed name on a guest join", () => {
    expect(teamsNameReady(false, true, "Arctic Notetaker", "Arctic Notetaker")).toBe(true);
    expect(teamsNameReady(false, true, "", "Arctic Notetaker")).toBe(false);
    expect(teamsNameReady(false, false, "", "Arctic Notetaker")).toBe(false);
  });

  it("needs no name field on a signed-in join", () => {
    expect(teamsNameReady(true, false, "", "Arctic Notetaker")).toBe(true);
  });

  it("still types the name if a signed-in join falls back to the guest screen", () => {
    expect(teamsNameReady(true, true, "", "Arctic Notetaker")).toBe(false);
    expect(teamsNameReady(true, true, "Arctic Notetaker", "Arctic Notetaker")).toBe(true);
  });
});

describe("Teams sign-in causes", () => {
  it("opens both with a head the app offers Connect → Teams on", () => {
    expect(TEAMS_SIGNIN_CAUSE).toMatch(/^This Teams meeting requires participants to sign in\b/);
    expect(TEAMS_SESSION_EXPIRED_CAUSE).toMatch(/^Teams sent .+ to Microsoft's sign-in page\b/);
  });
});

describe("teamsJoinTimeoutCause", () => {
  it("blames the pre-join screen when Join was never clicked", () => {
    expect(teamsJoinTimeoutCause(false, false)).toBe(TEAMS_PREJOIN_TIMEOUT_CAUSE);
  });

  it("is a lobby timeout once the lobby was seen", () => {
    expect(teamsJoinTimeoutCause(true, true)).toBe(TEAMS_LOBBY_TIMEOUT_CAUSE);
  });

  it("points at the tenant's bot policy when the lobby never appeared", () => {
    expect(teamsJoinTimeoutCause(true, false)).toBe(TEAMS_NO_LOBBY_CAUSE);
  });
});

describe("Teams anonymous-name disclosure gate", () => {
  it("DOM-clicks only the canonical enabled Teams Join button", async () => {
    const clicked = vi.fn();
    const button = document.createElement("button");
    button.dataset.tid = "prejoin-join-button";
    button.addEventListener("click", clicked);
    document.body.append(button);
    const locator = {
      evaluate: vi.fn(
        async (callback: (element: Element) => boolean) => callback(button),
      ),
    } as unknown as import("playwright").Locator;

    expect(await domClickVerifiedTeamsJoin(locator)).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);

    button.disabled = true;
    expect(await domClickVerifiedTeamsJoin(locator)).toBe(false);
    expect(clicked).toHaveBeenCalledTimes(1);

    button.disabled = false;
    button.dataset.tid = "another-button";
    expect(await domClickVerifiedTeamsJoin(locator)).toBe(false);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("never clicks Join while the display-name field is missing", async () => {
    const joinClick = vi.fn(async () => {});
    const joinEvaluate = vi.fn(async () => null);
    const locatorFor = (selector: string) => {
      const isJoin = selector === '[data-tid="prejoin-join-button"]';
      const locator = {
        first: () => locator,
        count: vi.fn(async () => 0),
        isVisible: vi.fn(async () => isJoin),
        isEnabled: vi.fn(async () => isJoin),
        click: isJoin ? joinClick : vi.fn(async () => {}),
        inputValue: vi.fn(async () => ""),
        fill: vi.fn(async () => {}),
        getAttribute: vi.fn(async () => null),
        evaluate: isJoin ? joinEvaluate : vi.fn(async () => null),
      };
      return locator;
    };
    const page = {
      goto: vi.fn(async () => null),
      waitForLoadState: vi.fn(async () => {}),
      locator: vi.fn(locatorFor),
      evaluate: vi.fn(async (source: unknown) =>
        typeof source === "string"
          ? { lobby: false, transient: false, terminal: null }
          : false,
      ),
      url: vi.fn(() => "https://teams.live.com/meet/123"),
    } as unknown as Page;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10);
    await teams.join(
      page,
      {
        botId: "bot-1",
        meetingId: "meeting-1",
        meetingUrl: "https://teams.live.com/meet/123",
        botName: "Arctic Notetaker",
        platform: "teams",
        callbackUrl: "https://callback.invalid",
      },
      undefined,
      controller.signal,
    );
    clearTimeout(timer);
    expect(joinClick).not.toHaveBeenCalled();
    expect(joinEvaluate).not.toHaveBeenCalled();
  });
});
