import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import type { BrowserContext } from "playwright";
import { config } from "./config.js";
import { startXvfb, waitForDisplay, waitForPort } from "./display.js";
import {
  accountProfileDir,
  connectedEmail,
  EMAIL_FILE,
  launchProfile,
  profileHasSession,
  exportProfileToMaster,
  syncSignedInMarker,
  probeAccountSession,
  clearSignedInMarker,
  contextHasGoogleSession,
  contextHasMicrosoftSession,
  contextHasZoomSession,
  type BotAccount,
} from "./profile.js";
import { recordLastAuth } from "./lastAuth.js";
import { SignInDriver, mayTypeOn, waitsOnPerson, type Credentials, type DriverState } from "./connectDriver.js";
import { classifyZoomSignInStep } from "./worker/join/zoomSignIn.js";
import { isMicrosoftLoginUrl, microsoftPasswordRefused } from "./microsoftLogin.js";
import { microsoftCredentialsFor, sameMicrosoftIdentity, seedMicrosoftSession } from "./microsoftSession.js";
import { isSharedAccount, renewSharedAccount, tryLockSharedAccount, unlockSharedAccount } from "./sharedAccountLock.js";
import { sleep } from "./worker/async.js";
import { isTotpKey } from "./totp.js";
import type { Outcome } from "./sessionKeeper.js";

/**
 * Signs the bot's accounts in from the browser: a headful Chromium on Xvfb, streamed over noVNC. Google's
 * lands in the profile the meeting worker uses, and only one Chromium may hold a profile, so a Connect session
 * and a meeting refuse each other.
 * Zoom and Teams have profiles of their own, opened in Chrome because that is the browser whose joins copy
 * them.
 */

const ACCOUNT_LABEL: Record<BotAccount, string> = { google: "Google", zoom: "Zoom", teams: "Microsoft" };

interface Session {
  account: BotAccount;
  startedAt: number;
  context: BrowserContext;
  xvfb: ChildProcess;
  // Null in the keeper's unattended session: nobody is watching.
  x11vnc: ChildProcess | null;
  novnc: ChildProcess | null;
  idleTimer: NodeJS.Timeout;
  sessionPoll: NodeJS.Timeout;
  driver: SignInDriver;
  /** Nobody will act on a `browser` or `error` step, so the keeper ends the session. */
  unattended: boolean;
  /** This session took the account's cross-replica lease (sharedAccountLock.ts) and gives it back at stop. */
  sharedLease: boolean;
  /** What to do with the typed credentials once signed in; dropped with the session. */
  email?: string;
  remember?: { password: string; totpSecret?: string };
}

interface LastResult {
  account: BotAccount;
  startedAt: number;
  outcome: "signed_in" | "closed";
}

let session: Session | null = null;
let starting = false;
let last: LastResult | null = null;

function writeConnectedEmail(account: BotAccount, email: string): void {
  try {
    writeFileSync(join(accountProfileDir(account), EMAIL_FILE), `${email.trim().toLowerCase()}\n`);
  } catch {
    /* display only */
  }
}

/**
 * Cookies from an earlier session survive a "Verify it's you" wall, so while the tab is on a sign-in page they
 * prove nothing and the marker must not be set from them.
 */
function stillSigningIn(context: BrowserContext, account: BotAccount): boolean {
  const url = context.pages()[0]?.url() ?? "";
  // A Zoom account that signs in with Microsoft is still signing in on Microsoft's pages.
  return account === "zoom"
    ? classifyZoomSignInStep(url) === "signin" || isMicrosoftLoginUrl(url)
    : mayTypeOn(account, url);
}

async function syncMarker(context: BrowserContext, account: BotAccount): Promise<void> {
  if (stillSigningIn(context, account)) return;
  await syncSignedInMarker(context, account);
}

function confirmSession(context: BrowserContext, account: BotAccount): Promise<boolean | null> {
  return account === "zoom"
    ? contextHasZoomSession(context)
    : account === "teams"
      ? contextHasMicrosoftSession(context)
      : contextHasGoogleSession(context);
}

export function connectActive(): boolean {
  // A session being torn down still has its Chrome on the profile until stopConnect's close resolves, so it
  // counts as active.
  return session !== null || starting || stopping !== null;
}

export function connectStatus(): {
  active: boolean;
  account: BotAccount | null;
  startedAt: number | null;
  connected: boolean;
  zoomConnected: boolean;
  teamsConnected: boolean;
  sign: DriverState | null;
  last: LastResult | null;
  emails: Record<BotAccount, string | null>;
  /** Whether a 2FA key is saved, never the key itself. */
  totpSaved: Record<BotAccount, boolean>;
} {
  return {
    active: session !== null,
    account: session?.account ?? null,
    startedAt: session?.startedAt ?? null,
    connected: profileHasSession(),
    zoomConnected: profileHasSession("zoom"),
    teamsConnected: profileHasSession("teams"),
    sign: session?.driver.state ?? null,
    last,
    emails: { google: connectedEmail("google"), zoom: connectedEmail("zoom"), teams: connectedEmail("teams") },
    totpSaved: {
      google: !!config.googleTotpSecret,
      zoom: !!config.zoomTotpSecret,
      teams: !!config.teamsTotpSecret,
    },
  };
}

export interface StartOptions extends Credentials {
  /** Keep the password and 2FA key for the bot's own later sign-ins. */
  remember?: boolean;
  /** Nobody is watching (the session keeper): no VNC stream. */
  unattended?: boolean;
}

function configuredTotp(account: BotAccount): string {
  if (account === "zoom") return config.zoomTotpSecret;
  if (account === "teams") return config.teamsTotpSecret;
  return config.googleTotpSecret;
}

/** The 2FA key falls back to the saved one, so reconnecting does not need it pasted again. */
export function credsOf(opts: StartOptions, account: BotAccount): Credentials {
  return {
    email: opts.email,
    password: opts.password,
    totpSecret: opts.totpSecret || configuredTotp(account) || undefined,
    // A stored secret is never typed into a browser somebody can watch, so Microsoft's stored credentials are used
    // only in an unattended re-auth.
    microsoft: opts.unattended ? opts.microsoft : undefined,
  };
}

/**
 * The password is kept only when the admin opted in. A 2FA key is kept whenever one was typed: typing it is
 * the intent, and Teams has no password switch to gate it.
 */
function rememberOf(opts: StartOptions): Session["remember"] {
  const password = opts.remember && opts.password ? opts.password : undefined;
  const totpSecret = opts.totpSecret || undefined;
  if (!password && !totpSecret) return undefined;
  return { password: password ?? "", totpSecret };
}

export function submitConnectCode(code: string): boolean {
  return session?.driver.submitCode(code) ?? false;
}

/** Idempotent. */
export async function startConnect(
  account: BotAccount = "google",
  opts: StartOptions = {},
): Promise<{ startedAt: number }> {
  // A teardown in flight still holds the display and the profile. One that failed is that session's problem.
  while (stopping) await stopping.catch(() => {});
  if (session) {
    if (session.account !== account) {
      throw new Error(`The ${ACCOUNT_LABEL[session.account]} sign-in is still open: finish it first.`);
    }
    // Same account again: a new attempt in the browser that is already up.
    session.email = opts.email;
    session.remember = rememberOf(opts);
    await session.driver.start(credsOf(opts, account));
    return { startedAt: session.startedAt };
  }
  if (starting) throw new Error("Connect session is already starting");
  starting = true;
  // Holds the cross-replica lease for the whole session, so another replica's keeper cannot open the same
  // profile. The keeper's own run already holds it (server.ts reserve).
  let sharedLease = false;
  // stopConnect reaches nothing until `session` is assigned at the end, so a throw before that must unwind here:
  // a stranded Xvfb keeps :99 and every later Connect is refused.
  const teardown: Array<() => void | Promise<void>> = [];
  const unwind = async () => {
    while (teardown.length) {
      try {
        await teardown.pop()!();
      } catch {
        /* a wedged resource must never strand the ones underneath it */
      }
    }
  };
  try {
    const { display, screen, vncPort, noVncPort } = config.connect;

    if (!opts.unattended && isSharedAccount(account)) {
      if (!tryLockSharedAccount(account, config.connect.idleTimeoutSec * 1000 + LEASE_MARGIN_MS)) {
        throw new Error(
          `The ${ACCOUNT_LABEL[account]} account is being checked or signed in on another bot right now. Try again in a minute.`,
        );
      }
      sharedLease = true;
      teardown.push(() => unlockSharedAccount(account));
    }

    const xvfb = startXvfb(display, screen);
    teardown.push(() => kill(xvfb));
    await waitForDisplay(display);

    if (account !== "google") mkdirSync(accountProfileDir(account), { recursive: true });
    const context = await launchProfile({
      headless: false,
      display,
      viewport: null,
      profileDir: account === "google" ? undefined : accountProfileDir(account),
      // The browser the meetings join in (worker/real.ts browserChannelFor), so the profile is written by the Chrome
      // that reads it.
      channel: "chrome",
      extraArgs: ["--start-maximized", `--window-size=${screen.split("x").slice(0, 2).join(",")}`],
    });
    teardown.push(() => context.close().catch(() => {}));
    const page = context.pages()[0] ?? (await context.newPage());

    // Google keeps every login it has seen and Meet opens the first, so a leftover one would keep the bot joining
    // as the wrong account. Without cookies, what is stored is the account that was typed.
    if (account === "google") await context.clearCookies();

    // Lends the browser the Teams account's Microsoft sign-in first (same address only), so the Microsoft step
    // answers itself.
    if (account === "zoom") await seedMicrosoftSession(context, opts.email || connectedEmail("zoom") || config.zoomEmail);

    let x11vnc: ChildProcess | null = null;
    let novnc: ChildProcess | null = null;
    if (!opts.unattended) {
      x11vnc = spawn(
        "x11vnc",
        ["-display", display, "-rfbport", String(vncPort), "-localhost", "-forever", "-shared", "-nopw", "-quiet"],
        { stdio: "ignore" }
      );
      const vnc = x11vnc;
      teardown.push(() => kill(vnc));
      novnc = spawn(
        "websockify",
        ["--web=/usr/share/novnc", String(noVncPort), `localhost:${vncPort}`],
        { stdio: "ignore" }
      );
      const web = novnc;
      teardown.push(() => kill(web));
      // Do not report the session up until the page's iframe can load.
      await waitForPort(noVncPort);
    }

    // Longer than reconnectUnattended's own deadline, so that deadline, which waits for the teardown, always ends
    // the run first.
    const idleMs = opts.unattended ? UNATTENDED_IDLE_MS : config.connect.idleTimeoutSec * 1000;
    const idleTimer = setTimeout(() => void stopConnect(), idleMs);
    idleTimer.unref?.();

    const sessionPoll = setInterval(() => void syncMarker(context, account), 15_000);
    sessionPoll.unref?.();

    // From here stopConnect owns these: empty the stack so the catch below cannot tear down a live session.
    const driver = new SignInDriver(page, account, credsOf(opts, account), {
      confirm: () => confirmSession(context, account),
      onDone: () => void finishSignedIn(),
    });
    session = {
      account,
      startedAt: Date.now(),
      context,
      xvfb,
      x11vnc,
      novnc,
      idleTimer,
      sessionPoll,
      driver,
      unattended: opts.unattended === true,
      sharedLease,
      email: opts.email,
      remember: rememberOf(opts),
    };
    last = null;
    teardown.length = 0;
    // Setup can take minutes on a loaded host, so stamp the lease again: it must outlast the idle timer plus the
    // teardown.
    if (isSharedAccount(account) && !renewSharedAccount(account, idleMs + LEASE_MARGIN_MS)) {
      console.warn(`[connect] ${account} sign-in lease could not be renewed; another replica may now take it`);
    }
    void driver.start();
    console.log(
      opts.unattended
        ? `[connect] ${account} unattended re-auth started on display ${display}`
        : `[connect] ${account} login session up, noVNC on :${noVncPort}, display ${display}`,
    );
    return { startedAt: session.startedAt };
  } catch (err) {
    await unwind();
    await stopConnect().catch(() => {});
    throw err;
  } finally {
    starting = false;
  }
}

async function finishSignedIn(): Promise<void> {
  const s = session;
  if (!s) return;
  if (s.email) writeConnectedEmail(s.account, s.email);
  // This instance uses the credentials from now on; the app saves them to Settings, which the rest of the fleet
  // reads at its next start.
  if (s.remember && s.account === "google") {
    if (s.remember.password) config.googlePassword = s.remember.password;
    if (s.remember.totpSecret) config.googleTotpSecret = s.remember.totpSecret;
  }
  if (s.remember && s.account === "zoom" && s.email) {
    if (s.remember.password) config.zoomPassword = s.remember.password;
    config.zoomEmail = s.email;
    if (s.remember.totpSecret) config.zoomTotpSecret = s.remember.totpSecret;
  }
  if (s.remember && s.account === "teams") {
    if (s.remember.password) config.teamsPassword = s.remember.password;
    if (s.remember.totpSecret) config.teamsTotpSecret = s.remember.totpSecret;
  }
  await stopConnect("signed_in");
}

/** `session` is cleared the moment a stop begins, but the browser is off the profile only once this resolves. */
let stopping: Promise<void> | null = null;

/**
 * A wedged Chrome must not hold `stopping`, and with it the keeper, dispatch and Connect: past this the
 * teardown carries on and releases the lease.
 */
const TEARDOWN_STEP_MS = 30_000;
const LEASE_MARGIN_MS = 2 * TEARDOWN_STEP_MS + 30_000;

async function bounded(what: string, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((r) => {
    timer = setTimeout(() => r("timeout"), TEARDOWN_STEP_MS);
    timer.unref?.();
  });
  try {
    const won = await Promise.race([work.then(() => "done" as const), timeout]);
    if (won === "timeout") console.warn(`[connect] ${what} took over ${TEARDOWN_STEP_MS / 1000}s; carrying on`);
  } catch (err) {
    console.warn(`[connect] ${what} failed: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

/** With no session open it returns the teardown in flight, so awaiting it always means the browser has closed. */
export function stopConnect(outcome: LastResult["outcome"] = "closed"): Promise<void> {
  const s = session;
  session = null;
  if (!s) return stopping ?? Promise.resolve();
  const run: Promise<void> = tearDown(s, outcome).finally(() => {
    if (stopping === run) stopping = null;
  });
  stopping = run;
  return run;
}

async function tearDown(s: Session, outcome: LastResult["outcome"]): Promise<void> {
  s.driver.stop();
  s.remember = undefined;
  last = { account: s.account, startedAt: s.startedAt, outcome };
  clearTimeout(s.idleTimer);
  clearInterval(s.sessionPoll);
  // The last look at the live browser, kept as the profile's marker (profile.ts).
  await bounded(`${s.account} sign-in check`, syncMarker(s.context, s.account));
  // `foxden doctor` ages this file against Google's session wall; a Zoom or Teams sign-in says nothing about it.
  await bounded(`${s.account} browser close`, s.context.close()); // Closing Chromium writes the profile to disk.
  // A browser can drop the session as it closes, and the fleet uses the profile on disk: ask Google again from
  // the saved profile. Only a session that survived the close counts as connected or is published.
  if (s.account === "google" && profileHasSession()) {
    const survived = await probeAccountSession("google");
    if (survived === false) {
      clearSignedInMarker();
      console.warn("[connect] google sign-in did not survive the browser closing; not connected, not published");
    }
  }
  if (s.account === "google") recordLastAuth(profileHasSession());
  // Only now, with the profile written and the browser gone, may another replica open it.
  if (s.sharedLease && isSharedAccount(s.account)) unlockSharedAccount(s.account);
  kill(s.novnc);
  kill(s.x11vnc);
  kill(s.xvfb);
  console.log(`[connect] ${s.account} login session stopped (connected=${profileHasSession(s.account)})`);
  // The Zoom and Teams profiles already sit on the shared volume.
  if (s.account !== "google") return;
  await exportProfileToMaster();
}

/** Never a credential. */
function describeWait(state: DriverState): string {
  switch (state.phase) {
    case "browser":
      return state.reason;
    case "error":
      return state.error;
    case "approve":
      return "a sign-in to approve on the account's phone";
    case "code":
      return `a ${state.method} code`;
    default:
      return state.phase;
  }
}

function kill(p: ChildProcess | null | undefined): void {
  try {
    p?.kill("SIGTERM");
  } catch {
    /* already gone */
  }
}

/** For an unattended sign-in. Never logged. */
export function storedCredentials(account: BotAccount): Credentials {
  if (account === "zoom") {
    const email = config.zoomEmail || connectedEmail("zoom") || undefined;
    return {
      email,
      password: config.zoomPassword || undefined,
      totpSecret: config.zoomTotpSecret || undefined,
      microsoft: microsoftCredentialsFor(email),
    };
  }
  if (account === "teams") {
    const email = connectedEmail("teams") || undefined;
    const password = config.teamsPassword || undefined;
    return {
      email,
      // A password Microsoft refused is not typed again until it changes.
      password: password && !(email && microsoftPasswordRefused(email, password)) ? password : undefined,
      totpSecret: config.teamsTotpSecret || undefined,
    };
  }
  return {
    email: connectedEmail("google") || undefined,
    password: config.googlePassword || undefined,
    totpSecret: config.googleTotpSecret || undefined,
  };
}

/**
 * A 2FA key alone is not enough: it answers the second factor. A Zoom account that signs in with Microsoft
 * needs no password of its own when the Teams account has the same address (microsoftSession.ts).
 */
export function hasStoredCredentials(account: BotAccount): boolean {
  const c = storedCredentials(account);
  if (!c.email) return false;
  if (c.password) return true;
  return account === "zoom" && sameMicrosoftIdentity(c.email);
}

/** Any account with a confirmed session, or with stored credentials to restore one. */
export function keeperAccounts(): BotAccount[] {
  const all: BotAccount[] = ["google", "zoom", "teams"];
  return all.filter((a) => profileHasSession(a) || hasStoredCredentials(a));
}

/** Checked once, so a broken key is a warning rather than silent failures. */
export function configuredTotpUsable(account: BotAccount): boolean {
  const secret = storedCredentials(account).totpSecret;
  return !secret || isTotpKey(secret);
}

const UNATTENDED_DEADLINE_MS = 150_000;
/** Past the deadline, so the deadline always ends the run. */
const UNATTENDED_IDLE_MS = UNATTENDED_DEADLINE_MS + 30_000;

/** Covers the probe, an unattended sign-in up to its deadline, and the teardown. */
export const KEEPER_LEASE_MS = UNATTENDED_DEADLINE_MS + 150_000;

/**
 * A confirmed sign-in publishes to the fleet as an interactive one does. `busy` when the profile is held: a
 * meeting can start after the caller's check. `needs_person` when the sign-in wants a human or nothing is
 * stored.
 */
export async function reconnectUnattended(account: BotAccount): Promise<Outcome> {
  if (connectActive()) return "busy";
  if (!hasStoredCredentials(account)) return "needs_person";
  const creds = storedCredentials(account);
  try {
    await startConnect(account, { ...creds, remember: false, unattended: true });
  } catch {
    return "error";
  }

  const deadline = Date.now() + UNATTENDED_DEADLINE_MS;
  try {
    while (Date.now() < deadline) {
      const s = session;
      if (!s) {
        // finishSignedIn is tearing the session down: wait for the browser to close, which writes the marker and
        // cookies, before reading the verdict or releasing the lease.
        await stopConnect().catch(() => {});
        return profileHasSession(account) ? "reauthed" : "needs_person";
      }
      const state = s.driver.state;
      if (state.phase === "signed_in") {
      } else if (waitsOnPerson(state)) {
        console.warn(`[connect] ${account} unattended re-auth needs a person: ${describeWait(state)}`);
        return "needs_person";
      }
      await sleep(1000);
    }
    return "error"; // timed out
  } finally {
    // Wait out any teardown: the caller releases the lease as soon as this returns.
    await stopConnect().catch(() => {});
  }
}
