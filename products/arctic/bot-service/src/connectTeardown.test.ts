/**
 * The keeper releases the cross-replica lease the moment reconnectUnattended
 * returns, so that return must wait until the re-auth Chrome has closed and
 * written the shared profile. Before this, a stop cleared `session` and the
 * keeper's loop returned while context.close() was still pending, and another
 * replica could open the profile under the closing browser.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { config } from "./config.js";
import { connectActive, reconnectUnattended } from "./connect.js";
import { tryLockSharedAccount, unlockSharedAccount } from "./sharedAccountLock.js";


const h = vi.hoisted(() => ({
  closeDone: false,
  closeResolve: null as null | (() => void),
}));

vi.mock("./display.js", () => ({
  startXvfb: () => ({ kill() {} }),
  waitForDisplay: async () => {},
  waitForPort: async () => {},
}));

vi.mock("./profile.js", () => {
  const page = { url: () => "https://zoom.us/profile", goto: async () => {} };
  const context = {
    pages: () => [page],
    newPage: async () => page,
    close: () =>
      new Promise<void>((r) => {
        h.closeResolve = () => {
          h.closeDone = true;
          r();
        };
      }),
  };
  return {
    accountProfileDir: () => "/tmp",
    connectedEmail: () => null,
    EMAIL_FILE: ".account-email",
    launchProfile: async () => context,
    profileHasSession: () => true,
    exportProfileToMaster: async () => {},
    syncSignedInMarker: async () => {},
    contextHasGoogleSession: async () => true,
    contextHasMicrosoftSession: async () => true,
    contextHasZoomSession: async () => true,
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
    constructor(_p: unknown, _a: unknown, _c: unknown, private hooks: { onDone: () => void }) {}
    async start() {
      // The provider confirms the sign-in shortly after the attempt starts.
      setTimeout(() => {
        this.state = { phase: "signed_in" };
        this.hooks.onDone();
      }, 50);
    }
    stop() {}
    submitCode() {
      return false;
    }
  }
  return {
    SignInDriver,
    mayTypeOn: () => false,
    waitsOnPerson: (s: { phase: string }) => ["browser", "error", "approve", "code"].includes(s.phase),
  };
});

const c = config as unknown as Record<string, unknown>;
const saved = { masterProfileDir: c.masterProfileDir, zoomEmail: c.zoomEmail, zoomPassword: c.zoomPassword };
let master = "";

afterEach(() => {
  h.closeResolve?.();
  unlockSharedAccount("zoom");
  Object.assign(c, saved);
  if (master) rmSync(master, { recursive: true, force: true });
});

it("a re-auth hands the lease back only after its browser has closed", async () => {
  master = mkdtempSync(join(tmpdir(), "lease-master-"));
  c.masterProfileDir = master;
  c.zoomEmail = "bot@acme.com";
  c.zoomPassword = "zoom-pw";

  // server.ts reserve(): the keeper takes the lease before the check.
  expect(tryLockSharedAccount("zoom", 300_000)).toBe(true);
  let settled = false;
  const run = reconnectUnattended("zoom").then((o) => {
    settled = true;
    return o;
  });

  // The driver confirms the sign-in and the teardown reaches context.close().
  await vi.waitFor(() => expect(h.closeResolve).not.toBeNull(), { timeout: 5_000 });
  // Give the keeper's 1 s poll time to see the cleared session.
  await new Promise((r) => setTimeout(r, 1_500));
  expect(settled).toBe(false);
  expect(connectActive()).toBe(true);
  expect(existsSync(join(master, ".signin-lock-zoom"))).toBe(true);

  h.closeResolve!();
  expect(await run).toBe("reauthed");
  expect(h.closeDone).toBe(true);
  expect(connectActive()).toBe(false);
  // server.ts release(), from checkOne's finally.
  unlockSharedAccount("zoom");
  expect(existsSync(join(master, ".signin-lock-zoom"))).toBe(false);
}, 15_000);
