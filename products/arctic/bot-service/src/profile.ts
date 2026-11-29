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
 * The bot's persistent Chromium profile — a dedicated Google (Workspace) account
 * that stays signed in across rebuilds (the dir is a mounted volume). Meet joins
 * and the Connect login flow drive the SAME profile, so a sign-in done once in
 * Connect is what Meet uses to join. Teams overrides this with a fresh anonymous
 * directory. Chromium locks the persistent profile, so only one user may run at
 * a time — the orchestrator keeps Meet and Connect mutually exclusive.
 */

/** Shared Chromium args for both meeting joins and the Connect login flow. */
const BASE_ARGS = [
  "--no-sandbox",
  "--no-first-run",
  "--no-default-browser-check",
  "--password-store=basic",
  // Recording hygiene: the bot's Xvfb display is what ffmpeg captures, so
  // anything Chromium paints into that display shows up in the mp4. Kiosk mode
  // drops the tab strip and address bar (~90px of browser chrome); the two
  // flags below suppress the "Chromium didn't shut down correctly" bubble and
  // the yellow "Chrome is being controlled by automated test software" bar.
  // Result: the recording IS the meeting content — no browser UI visible.
  "--kiosk",
  "--hide-crash-restore-bubble",
  "--disable-infobars",
  "--start-maximized",
];

export interface LaunchOpts {
  headless: boolean;
  /** Xvfb display (e.g. ":99") for the headful Connect flow. */
  display?: string;
  /** PulseAudio sink to route the call audio into (meeting worker only). */
  audioSink?: string;
  viewport?: { width: number; height: number } | null;
  extraArgs?: string[];
  /** Strip page CSP for meeting features that use loopback page resources:
   * Meet's participant-audio WebSocket and Teams' camera-beat media. */
  bypassCSP?: boolean;
  /**
   * Leave Chromium's ordinary automation disclosure intact. Teams actively
   * classifies external meeting bots; hiding this signal would be detection
   * evasion, so Teams joins set this true. Existing Meet/Connect behavior keeps
   * the recording-chrome suppression until it is changed as a separate scope.
   */
  discloseAutomation?: boolean;
  /** Override the persistent Google profile. Teams uses a fresh temporary
   * directory so its v1 join is genuinely anonymous and session-free. */
  profileDir?: string;
  /** Use an installed branded browser when its licensed media codecs are part
   * of the meeting platform contract. Teams requires H.264 on current calls. */
  channel?: "chrome" | "msedge";
  /** https origins allowed to reach 127.0.0.1 past Chrome's Local Network
   * Access gate (see allowLoopback). Meet's alone; every other site stays blocked. */
  loopbackOrigins?: readonly string[];
}

export async function launchProfile(opts: LaunchOpts): Promise<BrowserContext> {
  const profileDir = opts.profileDir ?? config.profileDir;
  clearStaleLock(profileDir);
  // Playwright's `env` option rejects undefined values, so copy only the defined
  // entries out of process.env.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  if (opts.display) env.DISPLAY = opts.display;
  if (opts.audioSink) env.PULSE_SINK = opts.audioSink;

  const context = await chromium.launchPersistentContext(profileDir, {
    // Google Chrome unless a caller names another: the image ships no other
    // browser, and Debian's Chromium drops the Google session on close (#3206).
    channel: opts.channel ?? "chrome",
    headless: opts.headless,
    viewport: opts.viewport === undefined ? { width: 1280, height: 800 } : opts.viewport,
    args: chromiumArgs(opts),
    // Drop `--enable-automation` — that single flag is what paints the yellow
    // "Chrome is being controlled by automated test software" bar across the
    // top of every tab (visible in the mp4 otherwise). Playwright still drives
    // Chromium fine without it; the flag is a UX signal, not a wire-protocol
    // requirement.
    ignoreDefaultArgs: ignoredChromiumArgs(opts),
    permissions: ["microphone", "camera"],
    bypassCSP: opts.bypassCSP ?? false,
    env,
  });
  if (opts.loopbackOrigins?.length) await allowLoopback(context, opts.loopbackOrigins);
  return context;
}

/** Chrome's names for the Local Network Access permissions: the first is the
 * original (Chrome 142), the other two the split that replaced it (Chrome 146). */
export const LOOPBACK_PERMISSIONS = ["localNetworkAccess", "localNetwork", "loopbackNetwork"] as const;

/** CDP's names for the camera and microphone. `Browser.grantPermissions`
 * REPLACES an origin's grants rather than adding to them, so the loopback grant
 * must carry these too: without them Meet read "Camera: Permission needed",
 * never asked for video, and the bot joined as an avatar (measured). */
export const MEDIA_PERMISSIONS = ["audioCapture", "videoCapture"] as const;

/**
 * Let `origins` reach 127.0.0.1. Chrome's Local Network Access gate (media
 * since Chrome 142, WebSockets since 147) refuses an https page that does so
 * until someone answers a prompt, and nobody does. Meet's participant-audio
 * WebSocket and its beat clips are exactly that request; without the grant
 * the beats never play and the participant-audio lane never connects, and the
 * call still transcribes on the mixed path, so nothing says so.
 *
 * Granted over CDP, scoped by origin: Playwright's own `local-network-access`
 * covers every origin and, before 1.63, only the original permission. Measured
 * in Chrome 154: refused without it, connected with it, and a
 * page on another origin still refused. Never throws: a browser that predates
 * the gate needs no grant, and one that renamed it is logged, not fatal.
 */
export async function allowLoopback(context: BrowserContext, origins: readonly string[]): Promise<void> {
  try {
    const browser = context.browser();
    const session = browser
      ? await browser.newBrowserCDPSession()
      : await context.newCDPSession(context.pages()[0] ?? (await context.newPage()));
    for (const origin of origins) {
      // The permission names are newer than Playwright's protocol types.
      await session.send("Browser.grantPermissions", { origin, permissions: [...LOOPBACK_PERMISSIONS, ...MEDIA_PERMISSIONS] } as never);
    }
    // Never detached: Chrome drops a session's permission grants when it
    // detaches (measured: the gate came straight back). It closes with the browser.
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
 * A crashed Chromium can leave a lock that blocks the next launch — but only the
 * lock of a Chromium that has actually exited is safe to remove. SingletonLock is
 * a symlink whose target encodes `<hostname>-<pid>`, so the holder is checked
 * first: a dead pid (or a lock we can't read one out of at all — absent, a plain
 * file as some Chromium builds write, or a malformed target) is stale and cleared
 * exactly as before. That is the maxConcurrent=1 path, where the previous browser
 * has always exited by the next launch.
 *
 * A live holder throws instead. Nothing stops BOT_MAX_CONCURRENT>1 against the
 * single shared profileDir (config.ts documents it as a knob to raise), and there
 * two launches would race: yanking the lock out from under a running Chromium
 * corrupts the profile and cookie DB silently, where failing is loud and
 * recoverable. A zombie still answers kill(pid, 0) and so throws too — a defunct
 * process holding the profile is a real fault, better surfaced than masked.
 */
export function clearStaleLock(profileDir = config.profileDir): void {
  const holder = lockHolderPid(profileDir);
  if (holder !== null && isProcessAlive(holder)) {
    throw new Error(`Chromium profile ${profileDir} is in use by live PID ${holder}`);
  }
  for (const f of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) {
    // No existsSync guard: SingletonLock is a *dangling* symlink (its target is
    // an encoding, not a path), and existsSync follows symlinks — so it answers
    // false for the very file we came to remove, and the lock outlived every
    // launch. rmSync already tolerates a missing path under `force`.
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
    return null; // absent, or not a symlink — unknown holder
  }
}

// --- Sign-in marker: the profile's "connected" ground truth ------------------
//
// Merely LOADING Google's login page writes cookies, so cookie-store size (see
// dirHasSession below) says "a browser ran here", not "the account signed in".
// Instead, whenever we hold a LIVE browser on the profile (Connect flow, or a
// successful authenticated meeting join) we read Google's auth cookies from the
// context and persist the verdict as a marker file. The marker — not the cookie
// store — is what "connected" means everywhere.

const SIGNED_IN_MARKER = ".signed-in";

/** Cookies that only exist on an authenticated Google session. */
const GOOGLE_AUTH_COOKIES = new Set(["SAPISID", "SID"]);

/**
 * Ground truth from a live browser: does this context hold an authenticated
 * Google session? Returns null when the cookies can't be read (e.g. the
 * context is mid-close) — "unknown", so callers leave the marker untouched.
 */
export async function contextHasGoogleSession(context: BrowserContext): Promise<boolean | null> {
  try {
    const cookies = await context.cookies("https://accounts.google.com");
    return cookies.some((c) => GOOGLE_AUTH_COOKIES.has(c.name));
  } catch {
    return null;
  }
}

/** Which account a profile holds: Meet's Google account, the Zoom one, or the
 * Microsoft 365 one Teams joins with. */
export type BotAccount = "google" | "zoom" | "teams";

export function accountProfileDir(account: BotAccount): string {
  if (account === "zoom") return config.zoomProfileDir;
  if (account === "teams") return config.teamsProfileDir;
  return config.profileDir;
}

/**
 * Microsoft Entra's sign-in cookie that survives a browser restart. It is set
 * only when the account answers "Stay signed in?" with Yes (or a Conditional
 * Access persistent-browser-session policy forces it), and it is what lets the
 * Teams web client renew its tokens in a later join. Its session-only sibling
 * (ESTSAUTH) dies with the Connect browser, so it is deliberately not enough:
 * a sign-in that would not outlive Connect must not read as connected.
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
 * Ground truth for Zoom, by asking Zoom rather than guessing cookie names:
 * the account profile page answers a signed-in session and redirects an
 * anonymous one to /signin. The request carries the context's own cookies.
 * Null when Zoom can't be reached — "unknown", as above.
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
 * The verdict of a Google session probe from the URL a request to the account
 * home settled on. Signed in, it stays on myaccount.google.com; signed out (or
 * server-side revoked, which the cookie check cannot see) Google redirects to
 * accounts.google.com. Anything else is "can't tell". Pure, so it is tested
 * without a browser.
 */
export function googleProbeVerdict(finalUrl: string, ok: boolean): boolean | null {
  let host: string;
  try {
    host = new URL(finalUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "accounts.google.com") return false;
  // Google now sends a signed-out visitor to the account marketing page
  // (www.google.com/account/about) rather than to a sign-in form. Reading that
  // as "can't tell" left the keeper logging `google: error` forever and never
  // signing the bot back in, so meetings failed at the door.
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
 * Ground truth for Google by asking Google, not by trusting cookies: Google can
 * revoke a session server-side and leave SAPISID/SID in the jar, so
 * `contextHasGoogleSession` reads connected when Meet already treats the bot as
 * a guest. A request to the account home follows the redirect a revoked session
 * gets, which is the honest tell. Null when Google can't be reached.
 */
export async function contextHasGoogleSessionLive(context: BrowserContext): Promise<boolean | null> {
  try {
    const res = await context.request.get("https://myaccount.google.com/", { timeout: 10_000 });
    return googleProbeVerdict(res.url(), res.ok());
  } catch {
    return null;
  }
}

/**
 * Open the account's own profile headlessly and ask the provider whether the
 * stored session is still good. Request-only (no page render), so it is cheap
 * and raises no "automated browser" flags. The caller must hold the profile
 * idle (no meeting, no live Connect): this takes the Chromium lock while it
 * runs. Null when it couldn't tell.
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
 * Check a live context and persist the verdict as the profile's sign-in
 * marker: written on a confirmed sign-in, removed on a confirmed sign-out,
 * untouched when unreadable. Best-effort — never breaks the calling flow.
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
 * The Meet green room's verdict on the Google session, which outranks the
 * cookie check above. Google can revoke a session server-side and leave every
 * cookie in the jar: `contextHasGoogleSession` still finds SAPISID, the app
 * keeps saying "connected", and Meet quietly treats the bot as a guest. That
 * ran in production for days — every join typed a name and
 * knocked, and the one host that refused guests read as "the call may have
 * ended". The name field is Meet's own answer: it is drawn for a signed-out
 * visitor and never for a signed-in one.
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
 * Drop the sign-in marker after a probe asked the provider and was told the
 * session is gone. Without this the marker from the last good sign-in
 * outlives the session: the Connect page reads "connected", and a re-auth that
 * stops on a sign-in page (where the teardown deliberately skips its own
 * check) publishes the signed-out profile to the fleet master as signed in.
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

/**
 * Has the bot account been signed in? True only when a live-browser check has
 * confirmed it (the marker file) — never inferred from cookie-store size, which
 * a mere visit to the login page already fattens past any threshold.
 */
/**
 * The address the account was connected with, kept beside its profile so the
 * app can say "Connected as notetaker@…". Written only from what the admin
 * typed on a sign-in that then succeeded; read back only as the address to
 * sign in again with (the session keeper, and a Zoom join's sign-in wall).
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
 * Seed a Zoom or Teams join's throwaway profile with that account's session. A
 * copy, not the account profile itself: concurrent joins can't share one locked
 * Chromium profile, and nothing a meeting does may write back to the account.
 * Chromium's lock files stay behind. False (logged) when the copy fails — the
 * join then goes in as a guest, exactly as it did before the account existed.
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
  // Cookie store location varies by Chromium build: newer network-service
  // builds use Default/Network/Cookies, others Default/Cookies. Check both.
  const candidates = [
    join(dir, "Default", "Network", "Cookies"),
    join(dir, "Default", "Cookies"),
  ];
  for (const cookies of candidates) {
    // Chromium keeps Cookies in a WAL-mode SQLite DB: rows written at sign-in
    // (SAPISID / __Secure-*PSID) live in the `-wal` sibling until a checkpoint
    // folds them into the main file — which may not happen while the Connect
    // browser is still open. Scan both, or a just-signed-in session reads as
    // "not connected".
    for (const f of [cookies, `${cookies}-wal`]) {
      try {
        if (!existsSync(f)) continue;
        // A *real* signed-in Google session, not just "the cookie file is
        // non-empty". SAPISID / __Secure-*PSID are set only after a successful
        // sign-in — the old `size > 1KB` check falsely reported "connected" the
        // moment Chromium loaded the login page. We scan raw bytes for the cookie
        // *names* only; values are never read or logged.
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

// --- Fleet profile propagation (see config.masterProfileDir) ---------------
//
// A re-auth done on one instance must reach the others automatically. We keep a
// shared "master" copy on a volume mounted into every instance and stamp it with
// a monotonic version. Export (working -> master) runs after a Connect sign-in;
// import (master -> working) runs before a meeting when the master is newer. A
// mkdir-based lock on the shared volume serialises the two across containers, and
// both hooks fire only when this instance's Chromium is idle, so a live profile
// is never copied over. Everything here is best-effort: a failure logs and is
// swallowed so it can never break a sign-in or a meeting join.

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

/** Mirror one profile dir onto another (contents, with deletes), minus our lock. */
async function mirror(src: string, dst: string): Promise<void> {
  mkdirSync(dst, { recursive: true });
  await pexec(
    "rsync",
    // The Zoom and Teams accounts live inside the master (config.zoomProfileDir,
    // config.teamsProfileDir); without their excludes, publishing the Google
    // profile would --delete them.
    [
      "-a",
      "--delete",
      `--exclude=/${LOCK_DIR}`,
      // The Zoom and Teams accounts' cross-replica leases (sharedAccountLock.ts).
      `--exclude=/${SHARED_LOCK_PREFIX}*`,
      `--exclude=/${VERSION_FILE}`,
      `--exclude=/${ZOOM_SUBDIR}`,
      `--exclude=/${TEAMS_SUBDIR}`,
      `${src}/`,
      `${dst}/`,
    ],
    { maxBuffer: 64 * 1024 * 1024 }
  );
  // Copy the version marker last so a reader never sees new files with an old
  // version (or vice-versa) if it races the excludes above.
  try {
    writeFileSync(join(dst, VERSION_FILE), String(versionOf(src)));
  } catch {
    /* ignore */
  }
}

/** Acquire the cross-instance lock (atomic mkdir on the shared volume). */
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
 * Publish this instance's signed-in profile to the shared master so the rest of
 * the fleet can pick it up. Called after a Connect sign-in persists. Refuses
 * without a confirmed sign-in marker — a fat-but-anonymous cookie store must
 * never be published fleet-wide as if it were a working account.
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

/**
 * Pull the shared master into this instance's working profile when it's newer
 * (a re-auth happened elsewhere). Called before a meeting, while Chromium is idle.
 */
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

/**
 * On boot, if nothing is published yet but this instance already holds a
 * signed-in profile (e.g. the initial seed), publish it — so the propagation
 * mechanism is armed from the very first deploy without any manual step.
 */
export async function bootstrapMasterIfEmpty(): Promise<void> {
  if (dirHasSession(config.masterProfileDir)) return;
  if (!profileHasSession()) return; // no confirmed sign-in — nothing worth publishing
  await exportProfileToMaster();
}
