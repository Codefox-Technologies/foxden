import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { lstatSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const launchPersistentContext = vi.hoisted(() =>
  vi.fn(async (_profileDir: string, _options: Record<string, unknown>) => ({})),
);
vi.mock("playwright", () => ({
  chromium: { launchPersistentContext },
}));

// clearStaleLock reads config.profileDir at call time, so a temp dir per test
// stands in for the real profile volume.
const profileDir = { path: "" };
vi.mock("./config.js", () => ({
  config: {
    get profileDir() {
      return profileDir.path;
    },
  },
}));

const {
  allowLoopback,
  chromiumArgs,
  clearStaleLock,
  googleProbeVerdict,
  ignoredChromiumArgs,
  launchProfile,
  LOOPBACK_PERMISSIONS,
  MEDIA_PERMISSIONS,
  profileHasSession,
  recordMeetSessionVerdict,
} = await import("./profile.js");

/** lstat, not exists: the lock is a dangling symlink and exists() follows it. */
function present(name: string): boolean {
  try {
    return !!lstatSync(join(profileDir.path, name));
  } catch {
    return false;
  }
}

/** A real Chromium lock: a symlink to `<hostname>-<pid>`, which is not a path. */
function writeLock(pid: number): void {
  symlinkSync(`myhost-${pid}`, join(profileDir.path, "SingletonLock"));
}

const DEAD_PID = 4_194_305; // above pid_max — never assignable

beforeEach(() => {
  launchPersistentContext.mockClear();
  profileDir.path = mkdtempSync(join(tmpdir(), "profile-test-"));
});

afterEach(() => {
  rmSync(profileDir.path, { recursive: true, force: true });
});

describe("clearStaleLock", () => {
  it("removes a dead holder's SingletonLock even though it dangles", () => {
    // The regression this guards: the removal used to sit behind existsSync,
    // which follows the symlink to a target that never exists — so the lock
    // survived every launch and Chromium refused the profile until a human
    // deleted it by hand.
    writeLock(DEAD_PID);
    clearStaleLock();
    expect(present("SingletonLock")).toBe(false);
  });

  it("removes the sibling lock files", () => {
    writeFileSync(join(profileDir.path, "SingletonCookie"), "");
    writeFileSync(join(profileDir.path, "SingletonSocket"), "");
    clearStaleLock();
    expect(present("SingletonCookie")).toBe(false);
    expect(present("SingletonSocket")).toBe(false);
  });

  it("leaves a live holder's lock alone and says who holds it", () => {
    writeLock(process.pid);
    expect(() => clearStaleLock()).toThrow(String(process.pid));
    expect(present("SingletonLock")).toBe(true);
  });

  it("clears a lock it can't read a pid out of", () => {
    // Some Chromium builds write a plain file rather than a symlink; an
    // unreadable holder is unknown, and unknown is treated as stale.
    writeFileSync(join(profileDir.path, "SingletonLock"), "not-a-symlink");
    clearStaleLock();
    expect(present("SingletonLock")).toBe(false);
  });

  it("is a no-op on a profile with no locks at all", () => {
    expect(() => clearStaleLock()).not.toThrow();
  });
});

describe("recordMeetSessionVerdict (Meet's green room outranks the cookie jar)", () => {
  it("clears a stale 'connected' marker when Meet asks for a guest name", () => {
    writeFileSync(join(profileDir.path, ".signed-in"), "2026-10-06T12:58:17.968Z");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    recordMeetSessionVerdict(false);
    expect(profileHasSession()).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Connect bot account"));
    warn.mockRestore();
  });

  it("stays quiet for an install that never signed a bot in", () => {
    // A guest-only self-host is a supported setup, not a fault to shout about.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    recordMeetSessionVerdict(false);
    expect(profileHasSession()).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("marks the profile connected when Meet opens a signed-in green room", () => {
    recordMeetSessionVerdict(true);
    expect(profileHasSession()).toBe(true);
  });
});

describe("Chromium automation disclosure", () => {
  it("launches Teams with its explicit anonymous profile and disclosed automation", async () => {
    const anonymousProfile = mkdtempSync(join(tmpdir(), "teams-profile-test-"));
    try {
      await launchProfile({
        headless: false,
        profileDir: anonymousProfile,
        discloseAutomation: true,
      });
      expect(launchPersistentContext).toHaveBeenCalledWith(
        anonymousProfile,
        expect.objectContaining({
          channel: "chrome",
          ignoreDefaultArgs: undefined,
        }),
      );
      const options = launchPersistentContext.mock.calls[0]?.[1];
      expect(options?.args).not.toContain(
        "--disable-blink-features=AutomationControlled",
      );
    } finally {
      rmSync(anonymousProfile, { recursive: true, force: true });
    }
  });

  it("can launch a Teams profile through branded Chrome for licensed codecs", async () => {
    await launchProfile({ headless: false, discloseAutomation: true, channel: "chrome" });
    expect(launchPersistentContext).toHaveBeenCalledWith(
      profileDir.path,
      expect.objectContaining({ channel: "chrome" }),
    );
  });

  it("does not hide automation signals for Teams joins", () => {
    const opts = { headless: false, discloseAutomation: true };
    expect(chromiumArgs(opts)).not.toContain(
      "--disable-blink-features=AutomationControlled",
    );
    expect(ignoredChromiumArgs(opts)).toBeUndefined();
  });

  it("preserves the existing profile behavior elsewhere", () => {
    const opts = { headless: false };
    expect(chromiumArgs(opts)).toContain(
      "--disable-blink-features=AutomationControlled",
    );
    expect(ignoredChromiumArgs(opts)).toEqual(["--enable-automation"]);
  });

  it("names every switch once, so Chrome can't silently drop one", () => {
    // Chrome keeps only the last copy of a repeated switch. Another meeting
    // bot repeated its feature switches and lost AutomationControlled that
    // way. If this list ever needs --disable-features, add it once,
    // comma-joined, and change this test.
    for (const discloseAutomation of [false, true]) {
      const args = chromiumArgs({ headless: false, discloseAutomation });
      const keys = args.map((arg) => arg.split("=")[0]);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).not.toContain("--disable-features");
    }
  });
});

describe("allowLoopback (Chrome's Local Network Access gate)", () => {
  function fakeContext(opts: { browser: boolean; fail?: boolean }) {
    const sent: Array<[string, unknown]> = [];
    const session = {
      send: vi.fn(async (method: string, params: unknown) => {
        if (opts.fail) throw new Error("Unknown permission type");
        sent.push([method, params]);
      }),
      detach: vi.fn(async () => {}),
    };
    const page = {};
    const context = {
      browser: () => (opts.browser ? { newBrowserCDPSession: async () => session } : null),
      newCDPSession: vi.fn(async () => session),
      pages: () => [page],
      newPage: vi.fn(),
    };
    return { context, session, sent, page };
  }

  it("grants each origin the loopback permissions plus camera and mic, which the grant would otherwise revoke", async () => {
    const { context, session, sent } = fakeContext({ browser: true });
    await allowLoopback(context as never, ["https://meet.google.com"]);
    expect(sent).toEqual([
      ["Browser.grantPermissions", { origin: "https://meet.google.com", permissions: [...LOOPBACK_PERMISSIONS, ...MEDIA_PERMISSIONS] }],
    ]);
    expect(LOOPBACK_PERMISSIONS).toEqual(["localNetworkAccess", "localNetwork", "loopbackNetwork"]);
    expect(MEDIA_PERMISSIONS).toEqual(["audioCapture", "videoCapture"]);
    // Chrome revokes a session's grants when it detaches.
    expect(session.detach).not.toHaveBeenCalled();
  });

  it("uses a page session where the context has no browser handle", async () => {
    const { context, sent, page } = fakeContext({ browser: false });
    await allowLoopback(context as never, ["https://meet.google.com"]);
    expect(context.newCDPSession).toHaveBeenCalledWith(page);
    expect(sent).toHaveLength(1);
  });

  it("logs and carries on when the browser refuses the grant", async () => {
    const { context } = fakeContext({ browser: true, fail: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(allowLoopback(context as never, ["https://meet.google.com"])).resolves.toBeUndefined();
    expect(warn.mock.calls[0]?.[0]).toMatch(/https:\/\/meet\.google\.com.*Local Network Access/);
    warn.mockRestore();
  });

  it("is asked for only when the launch names origins", async () => {
    const { context, sent } = fakeContext({ browser: true });
    launchPersistentContext.mockResolvedValueOnce(context as never).mockResolvedValueOnce(context as never);
    await launchProfile({ headless: false, channel: "chrome" });
    expect(sent).toEqual([]);
    await launchProfile({ headless: false, channel: "chrome", loopbackOrigins: ["https://meet.google.com"] });
    expect(sent).toHaveLength(1);
  });
});

describe("googleProbeVerdict (session probe, not the cookie jar)", () => {
  it("staying on myaccount.google.com is signed in", () => {
    expect(googleProbeVerdict("https://myaccount.google.com/", true)).toBe(true);
  });
  it("a redirect to accounts.google.com is signed out (the revoke a cookie check misses)", () => {
    expect(googleProbeVerdict("https://accounts.google.com/ServiceLogin?continue=x", false)).toBe(false);
    expect(googleProbeVerdict("https://accounts.google.com/v3/signin/identifier", true)).toBe(false);
  });
  it("a redirect to the signed-out account page on www.google.com is signed out", () => {
    expect(googleProbeVerdict("https://www.google.com/account/about/?hl=en-US", true)).toBe(false);
    expect(googleProbeVerdict("https://www.google.com/account/about", true)).toBe(false);
  });
  it("anything else, or a non-ok account page, is unknown", () => {
    expect(googleProbeVerdict("https://www.google.com/", true)).toBeNull();
    expect(googleProbeVerdict("https://myaccount.google.com/", false)).toBeNull();
    expect(googleProbeVerdict("https://consent.google.com/", true)).toBeNull();
    expect(googleProbeVerdict("not a url", true)).toBeNull();
  });
});
