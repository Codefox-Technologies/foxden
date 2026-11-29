/**
 * A Google Connect must start with no Google login in the profile.
 *
 * The bot profile held a stale login at index 0 and
 * the connected bot account at index 1. ServiceLogin landed on
 * myaccount.google.com as the stale account, Connect reported success and wrote
 * the typed address, and Meet kept opening the stale session ("Verify it's
 * you") on every join. Clearing the cookies up front forces the sign-in to
 * happen for the account that was typed. Zoom and Teams profiles are left alone.
 */
import { afterEach, expect, it, vi } from "vitest";
import { startConnect, stopConnect } from "./connect.js";

const h = vi.hoisted(() => ({ clearCookies: vi.fn(async () => {}) }));

vi.mock("./display.js", () => ({
  startXvfb: () => ({ kill() {} }),
  waitForDisplay: async () => {},
  waitForPort: async () => {},
}));

vi.mock("./profile.js", () => {
  const page = { url: () => "https://accounts.google.com/", goto: async () => {} };
  const context = {
    pages: () => [page],
    newPage: async () => page,
    clearCookies: h.clearCookies,
    close: async () => {},
  };
  return {
    accountProfileDir: () => "/tmp",
    connectedEmail: () => null,
    EMAIL_FILE: ".account-email",
    launchProfile: async () => context,
    profileHasSession: () => false,
    exportProfileToMaster: async () => {},
    syncSignedInMarker: async () => {},
    contextHasGoogleSession: async () => null,
    contextHasMicrosoftSession: async () => null,
    contextHasZoomSession: async () => null,
  };
});

vi.mock("./microsoftSession.js", () => ({
  microsoftCredentialsFor: () => undefined,
  sameMicrosoftIdentity: () => false,
  seedMicrosoftSession: async () => false,
}));

vi.mock("./connectDriver.js", () => {
  class SignInDriver {
    state: { phase: string } = { phase: "working" };
    async start() {}
    stop() {}
    submitCode() {
      return false;
    }
  }
  return { SignInDriver, mayTypeOn: () => false, waitsOnPerson: () => false };
});

afterEach(async () => {
  await stopConnect().catch(() => {});
  h.clearCookies.mockClear();
});

it("drops every stored Google login before a Google sign-in starts", async () => {
  await startConnect("google", { email: "bot@example.com", unattended: true });
  expect(h.clearCookies).toHaveBeenCalledTimes(1);
});

it("leaves a Zoom profile's cookies alone", async () => {
  await startConnect("zoom", { email: "bot@acme.com", unattended: true });
  expect(h.clearCookies).not.toHaveBeenCalled();
});
