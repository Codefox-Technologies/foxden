import { existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { config } from "./config.js";
import { isProcessAlive, pidFromSingletonLock } from "./util/proc.js";
import { SHARED_LOCK_PREFIX } from "./sharedAccountLock.js";

const pexec = promisify(execFile);

/**
 * The bot's Google profile, on a volume. Meet joins and Connect use the same one, so a sign-in in Connect is
 * what Meet joins with. Chromium locks it, so only one of them may run at a time.
 */

const BASE_ARGS = [
  "--no-sandbox",
  "--no-first-run",
  "--no-default-browser-check",
  "--password-store=basic",
  // The bot's display is what ffmpeg records, so no browser chrome, crash bubble or automation bar may show.
  "--kiosk",
  "--hide-crash-restore-bubble",
  "--disable-infobars",
  "--start-maximized",
];

export interface LaunchOpts {
  headless: boolean;
  display?: string;
  audioSink?: string;
  viewport?: { width: number; height: number } | null;
  extraArgs?: string[];
  /** For page features that use loopback: Meet's participant-audio WebSocket and Teams' tile clips. */
  bypassCSP?: boolean;
  /**
   * Leaves Chromium's automation signal on. Teams classifies meeting bots, and hiding it would be detection
   * evasion, so Teams joins set this.
   */
  discloseAutomation?: boolean;
  /** Teams guests use a fresh temporary directory, so the join is anonymous. */
  profileDir?: string;
  /** Use an installed branded browser when its licensed media codecs are part
   * of the meeting platform contract. Teams requires H.264 on current calls. */
  channel?: "chrome" | "msedge";
  /**
   * https origins allowed to reach 127.0.0.1 past Chrome's Local Network Access gate (allowLoopback). Meet's
   * alone; every other site stays blocked.
   */
  loopbackOrigins?: readonly string[];
}

export async function launchProfile(opts: LaunchOpts): Promise<BrowserContext> {
  const profileDir = opts.profileDir ?? config.profileDir;
  clearStaleLock(profileDir);
  // Playwright's `env` rejects undefined values.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  if (opts.display) env.DISPLAY = opts.display;
  if (opts.audioSink) env.PULSE_SINK = opts.audioSink;

  const context = await chromium.launchPersistentContext(profileDir, {
    // The image ships no other browser, and Debian's Chromium drops the Google session on close.
    channel: opts.channel ?? "chrome",
    headless: opts.headless,
    viewport: opts.viewport === undefined ? { width: 1280, height: 800 } : opts.viewport,
    args: chromiumArgs(opts),
    // `--enable-automation` paints the yellow automation bar into the recording. Playwright does not need it.
    ignoreDefaultArgs: ignoredChromiumArgs(opts),
    permissions: ["microphone", "camera"],
    bypassCSP: opts.bypassCSP ?? false,
    env,
  });
  if (opts.loopbackOrigins?.length) await allowLoopback(context, opts.loopbackOrigins);
  return context;
}

/** Chrome's names for these permissions: the original, and the two that replaced it. */
export const LOOPBACK_PERMISSIONS = ["localNetworkAccess", "localNetwork", "loopbackNetwork"] as const;

/**
 * `Browser.grantPermissions` replaces an origin's grants rather than adding to them, so the loopback grant
 * must carry the camera and microphone too, or the bot joins as an avatar.
 */
export const MEDIA_PERMISSIONS = ["audioCapture", "videoCapture"] as const;

/**
 * Chrome refuses an https page that reaches 127.0.0.1 until somebody answers a prompt. Without this grant the
 * beats never play and the participant-audio lane never connects, and nothing says so.
 * Over CDP, scoped by origin: Playwright's own permission covers every origin. Never throws: an older browser
 * needs no grant, and a renamed permission is logged.
 */
export async function allowLoopback(context: BrowserContext, origins: readonly string[]): Promise<void> {
  try {
    const browser = context.browser();
    const session = browser
      ? await browser.newBrowserCDPSession()
      : await context.newCDPSession(context.pages()[0] ?? (await context.newPage()));
    for (const origin of origins) {
      // Newer than Playwright's protocol types.
      await session.send("Browser.grantPermissions", { origin, permissions: [...LOOPBACK_PERMISSIONS, ...MEDIA_PERMISSIONS] } as never);
    }
    // Never detached: Chrome drops a session's grants when it detaches. It closes with the browser.
  } catch (err) {
    console.warn(
      `[launch] could not let ${origins.join(", ")} reach 127.0.0.1 (${(err as Error).message}); ` +
        "Meet's beat clips and participant-audio lane will be blocked by Local Network Access",
    );
  }
}

export function chromiumArgs(opts: LaunchOpts): string[] {
  return [
    ...BASE_ARGS,
    ...(opts.discloseAutomation
      ? []
      : ["--disable-blink-features=AutomationControlled"]),
    ...(opts.extraArgs || []),
  ];
}

export function ignoredChromiumArgs(opts: LaunchOpts): string[] | undefined {
  return opts.discloseAutomation ? undefined : ["--enable-automation"];
}

/**
 * Removes only the lock of a Chromium that has exited: SingletonLock's target is `<hostname>-<pid>`. A dead or
 * unreadable pid is stale. A live holder throws, because pulling the lock from a running Chromium corrupts the
 * profile silently. A zombie counts as live.
 */
export function clearStaleLock(profileDir = config.profileDir): void {
  const holder = lockHolderPid(profileDir);
  if (holder !== null && isProcessAlive(holder)) {
    throw new Error(`Chromium profile ${profileDir} is in use by live PID ${holder}`);
  }
  for (const f of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) {
    // No existsSync: SingletonLock is a dangling symlink, so existsSync answers false for the file we came to
    // remove.
    try {
      rmSync(join(profileDir, f), { force: true });
    } catch {
      /* ignore */
    }
  }
}

/** The pid recorded in SingletonLock, or null when there isn't a readable one. */
function lockHolderPid(profileDir: string): number | null {
  try {
    return pidFromSingletonLock(readlinkSync(join(profileDir, "SingletonLock")));
  } catch {
    return null; // Absent, or not a symlink: holder unknown.
  }
}

// The marker file, not the cookie store, is what "connected" means everywhere: loading Google's login page
// already writes cookies. It is written only from a live browser's auth cookies.

const SIGNED_IN_MARKER = ".signed-in";

/** Only on an authenticated Google session. */
const GOOGLE_AUTH_COOKIES = new Set(["SAPISID", "SID"]);

/** Null means unknown (the context is closing), so callers leave the marker alone. */
export async function contextHasGoogleSession(context: BrowserContext): Promise<boolean | null> {
  try {
    const cookies = await context.cookies("https://accounts.google.com");
    return cookies.some((c) => GOOGLE_AUTH_COOKIES.has(c.name));
  } catch {
    return null;
  }
}

export type BotAccount = "google" | "zoom" | "teams";

export function accountProfileDir(account: BotAccount): string {
  if (account === "zoom") return config.zoomProfileDir;
  if (account === "teams") return config.teamsProfileDir;
  return config.profileDir;
}

/**
 * Set only when "Stay signed in?" is answered Yes (or a policy forces it). Its session-only sibling, ESTSAUTH,
 * dies with the Connect browser, so it must not count as connected.
 */
const MICROSOFT_PERSISTENT_COOKIE = "ESTSAUTHPERSISTENT";

export async function contextHasMicrosoftSession(context: BrowserContext): Promise<boolean | null> {
  try {
    const cookies = await context.cookies("https://login.microsoftonline.com");
    return cookies.some((c) => c.name === MICROSOFT_PERSISTENT_COOKIE);
  } catch {
    return null;
  }
}

/**
 * Asks Zoom rather than guess cookie names: the profile page redirects an anonymous visitor to /signin. Null
 * when Zoom cannot be reached.
 */
export async function contextHasZoomSession(context: BrowserContext): Promise<boolean | null> {
  try {
    const res = await context.request.get("https://zoom.us/profile", { timeout: 10_000 });
    if (/^\/signin(?:\/|$)/i.test(new URL(res.url()).pathname)) return false;
    return res.ok() ? true : null;
  } catch {
    return null;
  }
}

/**
 * Read from the URL a request to the account home ended on. Signed out or revoked, Google redirects to
 * accounts.google.com. Anything else is "can't tell".
 */
export function googleProbeVerdict(finalUrl: string, ok: boolean): boolean | null {
  let host: string;
  try {
    host = new URL(finalUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "accounts.google.com") return false;
  // Google also sends a signed-out visitor to its account marketing page. Read as "can't tell", the keeper would
  // never sign the bot back in.
  if (host === "www.google.com" || host === "google.com") {
    let path: string;
    try {
      path = new URL(finalUrl).pathname.toLowerCase();
    } catch {
      return null;
    }
    if (path === "/account/about" || path.startsWith("/account/about/")) return false;
    return null;
  }
  if (host === "myaccount.google.com") return ok ? true : null;
  return null;
}

/**
 * Google can revoke a session and leave SAPISID/SID in the jar, so ask it: a revoked session is redirected.
 * Null when Google cannot be reached.
 */
async function contextHasGoogleSessionLive(context: BrowserContext): Promise<boolean | null> {
  try {
    const res = await context.request.get("https://myaccount.google.com/", { timeout: 10_000 });
    return googleProbeVerdict(res.url(), res.ok());
  } catch {
    return null;
  }
}

/**
 * Requests only, no page. The caller must hold the profile idle (no meeting, no Connect), because this takes
 * the Chromium lock. Null when it could not tell.
 */
export async function probeAccountSession(account: BotAccount): Promise<boolean | null> {
  let context: BrowserContext | null = null;
  try {
    context = await launchProfile({ headless: true, channel: "chrome", profileDir: accountProfileDir(account) });
    if (account === "zoom") return await contextHasZoomSession(context);
    if (account === "teams") return await contextHasMicrosoftSession(context);
    return await contextHasGoogleSessionLive(context);
  } catch {
    return null;
  } finally {
    await context?.close().catch(() => {});
  }
}

/**
 * Written on a confirmed sign-in, removed on a confirmed sign-out, untouched when unreadable. Never breaks the
 * caller.
 */
export async function syncSignedInMarker(context: BrowserContext, account: BotAccount = "google"): Promise<void> {
  const signedIn =
    account === "zoom"
      ? await contextHasZoomSession(context)
      : account === "teams"
        ? await contextHasMicrosoftSession(context)
        : await contextHasGoogleSession(context);
  if (signedIn === null) return;
  writeSignedInMarker(signedIn, account);
}

/**
 * Outranks the cookie check: Google can revoke a session and leave every cookie, and Meet then treats the bot
 * as a guest. The green room draws a name field only for a signed-out visitor.
 */
export function recordMeetSessionVerdict(signedIn: boolean): void {
  const was = profileHasSession();
  writeSignedInMarker(signedIn);
  if (was && !signedIn) {
    console.warn(
      "[profile] Meet asked the bot for a guest name: the Google session is signed out " +
        "although its cookies remain. Joining as a guest; reconnect the bot account " +
        "(Settings → Connect bot account)."
    );
  }
}

/**
 * Without this the marker outlives the session: Connect reads "connected", and a teardown that skips its own
 * check publishes the signed-out profile to the fleet.
 */
export function clearSignedInMarker(account: BotAccount = "google"): void {
  writeSignedInMarker(false, account);
}

function writeSignedInMarker(signedIn: boolean, account: BotAccount = "google"): void {
  const marker = join(accountProfileDir(account), SIGNED_IN_MARKER);
  try {
    if (signedIn) {
      writeFileSync(marker, new Date().toISOString());
    } else {
      rmSync(marker, { force: true });
    }
  } catch (err) {
    console.warn("[profile] sign-in marker update failed:", err instanceof Error ? err.message : err);
  }
}

/** True only when a live browser confirmed it (the marker), never inferred from the cookie store. */
/**
 * Written only from what the admin typed on a sign-in that then succeeded, and read back as the address to
 * sign in again with.
 */
export const EMAIL_FILE = ".account-email";

export function connectedEmail(account: BotAccount): string | null {
  try {
    return readFileSync(join(accountProfileDir(account), EMAIL_FILE), "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function profileHasSession(account: BotAccount = "google"): boolean {
  return existsSync(join(accountProfileDir(account), SIGNED_IN_MARKER));
}

/**
 * A copy: concurrent joins cannot share a locked profile, and nothing a meeting does may write back to the
 * account. Lock files stay behind. False when the copy fails, and the join goes in as a guest.
 */
export async function copyAccountSession(account: "zoom" | "teams", dst: string): Promise<boolean> {
  try {
    await cp(accountProfileDir(account), dst, {
      recursive: true,
      filter: (src) => !/[\\/]Singleton(Lock|Cookie|Socket)$/.test(src),
    });
    return true;
  } catch (err) {
    console.warn(`[profile] could not copy the ${account} session:`, err instanceof Error ? err.message : err);
    return false;
  }
}

function dirHasSession(dir: string): boolean {
  // The location varies by Chromium build.
  const candidates = [
    join(dir, "Default", "Network", "Cookies"),
    join(dir, "Default", "Cookies"),
  ];
  for (const cookies of candidates) {
    // Cookies is a WAL-mode SQLite database: rows written at sign-in stay in `-wal` until a checkpoint, so read
    // both.
    for (const f of [cookies, `${cookies}-wal`]) {
      try {
        if (!existsSync(f)) continue;
        // Looks for cookie names set only after a sign-in, not the file's size. Values are never read or logged.
        const buf = readFileSync(f);
        if (
          buf.includes("SAPISID") ||
          buf.includes("__Secure-1PSID") ||
          buf.includes("__Secure-3PSID")
        ) {
          return true;
        }
      } catch {
        /* try the next file */
      }
    }
  }
  return false;
}

// A sign-in on one instance reaches the others through a master copy on the shared volume, stamped with a
// version. Export runs after a Connect, import before a meeting when the master is newer. A mkdir lock
// serialises them across containers, and both run only while this instance's Chromium is idle. A failure is
// logged and never breaks a sign-in or a join.

const VERSION_FILE = ".profile-version";
const LOCK_DIR = ".synclock";
const ZOOM_SUBDIR = "zoom";
const TEAMS_SUBDIR = "teams";

function versionOf(dir: string): number {
  try {
    return Number(readFileSync(join(dir, VERSION_FILE), "utf8").trim()) || 0;
  } catch {
    return 0;
  }
}

async function mirror(src: string, dst: string): Promise<void> {
  mkdirSync(dst, { recursive: true });
  await pexec(
    "rsync",
    // The Zoom and Teams accounts live inside the master; without these excludes, publishing the Google profile
    // would --delete them.
    [
      "-a",
      "--delete",
      `--exclude=/${LOCK_DIR}`,
      // The Zoom and Teams accounts' leases (sharedAccountLock.ts).
      `--exclude=/${SHARED_LOCK_PREFIX}*`,
      `--exclude=/${VERSION_FILE}`,
      `--exclude=/${ZOOM_SUBDIR}`,
      `--exclude=/${TEAMS_SUBDIR}`,
      `${src}/`,
      `${dst}/`,
    ],
    { maxBuffer: 64 * 1024 * 1024 }
  );
  // The version marker goes last, so a reader never sees new files with an old version.
  try {
    writeFileSync(join(dst, VERSION_FILE), String(versionOf(src)));
  } catch {
    /* ignore */
  }
}

/** An atomic mkdir on the shared volume. */
async function withMasterLock<T>(fn: () => Promise<T>, waitMs = 20_000): Promise<T | null> {
  try {
    mkdirSync(config.masterProfileDir, { recursive: true });
  } catch {
    /* ignore */
  }
  const lock = join(config.masterProfileDir, LOCK_DIR);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lock); // fails if held by another instance
      break;
    } catch {
      if (Date.now() > deadline) return null;
      await delay(300);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      rmSync(lock, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/**
 * Refuses without a confirmed sign-in marker: an anonymous cookie store must never be published to the fleet
 * as a working account.
 */
export async function exportProfileToMaster(): Promise<void> {
  try {
    if (!profileHasSession()) {
      console.warn("[profile] refusing to publish to master: no confirmed sign-in marker in the profile");
      return;
    }
    await withMasterLock(async () => {
      writeFileSync(join(config.profileDir, VERSION_FILE), String(Date.now()));
      await mirror(config.profileDir, config.masterProfileDir);
      console.log(`[profile] published signed-in profile to master (v=${versionOf(config.masterProfileDir)})`);
    });
  } catch (err) {
    console.error("[profile] export to master failed:", err instanceof Error ? err.message : err);
  }
}

/** Called before a meeting, while Chromium is idle. */
export async function importProfileFromMaster(): Promise<void> {
  try {
    if (!dirHasSession(config.masterProfileDir)) return; // nothing published yet
    if (versionOf(config.masterProfileDir) <= versionOf(config.profileDir)) return; // already current
    await withMasterLock(async () => {
      if (versionOf(config.masterProfileDir) <= versionOf(config.profileDir)) return;
      await mirror(config.masterProfileDir, config.profileDir);
      console.log(`[profile] pulled newer profile from master (v=${versionOf(config.profileDir)})`);
    });
  } catch (err) {
    console.error("[profile] import from master failed:", err instanceof Error ? err.message : err);
  }
}

export async function bootstrapMasterIfEmpty(): Promise<void> {
  if (dirHasSession(config.masterProfileDir)) return;
  if (!profileHasSession()) return;
  await exportProfileToMaster();
}
