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
 * Connect flow — sign the bot's Google account in from the browser, no SSH.
 *
 * Brings up a headful Chromium on a virtual display (Xvfb) pointed at Google's
 * sign-in, then streams that display over VNC (x11vnc) + websockify/noVNC so an
 * admin can complete the login (incl. 2FA) inside the app's Connect page. The
 * sign-in lands in the SAME persistent profile the meeting worker uses, so once
 * connected the bot joins authenticated. Auto-stops after an idle timeout.
 *
 * Only one Chromium may hold the profile at a time, so the orchestrator refuses
 * to start a meeting while a Connect session is live, and vice-versa.
 *
 * The same flow signs in the bot's Zoom account, for hosts that only admit
 * signed-in Zoom users. That goes to its own profile (config.zoomProfileDir),
 * on Chrome — the browser Zoom joins run on, so the profile they copy is one
 * that browser wrote — and nothing of the Google account is involved. The bot's
 * Microsoft 365 account for Teams (config.teamsProfileDir) works the same way.
 */

const ACCOUNT_LABEL: Record<BotAccount, string> = { google: "Google", zoom: "Zoom", teams: "Microsoft" };

interface Session {
  account: BotAccount;
  startedAt: number;
  context: BrowserContext;
  xvfb: ChildProcess;
  // Null in an unattended session (the keeper's re-auth): nobody is watching, so
  // there is no VNC to stream.
  x11vnc: ChildProcess | null;
  novnc: ChildProcess | null;
  idleTimer: NodeJS.Timeout;
  sessionPoll: NodeJS.Timeout;
  driver: SignInDriver;
  /** No person will act on a `browser`/`error` step; the keeper ends the session instead. */
  unattended: boolean;
  /** This session took the account's cross-replica lease (sharedAccountLock.ts) and gives it back at stop. */
  sharedLease: boolean;
  /** What to do with the typed credentials once signed in; dropped with the session. */
  email?: string;
  remember?: { password: string; totpSecret?: string };
}

/** How the last Connect session ended, so the app can say so after the browser is gone. */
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
 * Whether the live tab is still on the provider's sign-in pages. Cookies from
 * an earlier session survive a "Verify it's you" wall, so while this is true
 * they prove nothing, and the marker must not be set from them.
 */
function stillSigningIn(context: BrowserContext, account: BotAccount): boolean {
  const url = context.pages()[0]?.url() ?? "";
  // A Zoom account that signs in with Microsoft is mid-sign-in on Microsoft's pages too.
  return account === "zoom"
    ? classifyZoomSignInStep(url) === "signin" || isMicrosoftLoginUrl(url)
    : mayTypeOn(account, url);
}

/** The cookie check, but never while the tab is still on a sign-in page. */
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
  // A session being torn down still has its Chrome on the profile until
  // stopConnect's close resolves, so it counts as active until then.
  return session !== null || starting || stopping !== null;
}

export function connectStatus(): {
  active: boolean;
  account: BotAccount | null;
  startedAt: number | null;
  connected: boolean;
  zoomConnected: boolean;
  teamsConnected: boolean;
  /** Where the live sign-in stands. The profile flags above say nothing about it. */
  sign: DriverState | null;
  last: LastResult | null;
  emails: Record<BotAccount, string | null>;
  /** Whether a 2FA key is already saved per account (never the key itself), so the form can say "leave blank to keep it". */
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
  /** Keep the password (and 2FA key) for the bot's own use after a successful sign-in (Google's re-verification, Zoom's wall, future sign-ins). */
  remember?: boolean;
  /** No person is watching (the session keeper): skip the VNC stream and drive to a conclusion. */
  unattended?: boolean;
}

/** The 2FA key already stored for an account, so a reconnect needn't re-enter it. */
function configuredTotp(account: BotAccount): string {
  if (account === "zoom") return config.zoomTotpSecret;
  if (account === "teams") return config.teamsTotpSecret;
  return config.googleTotpSecret;
}

/**
 * The credentials a start opens the driver with. The 2FA key falls back to the
 * one already saved for this account, so an admin reconnecting (e.g. after the
 * session expired) does not have to paste it again for the bot to answer 2FA.
 */
export function credsOf(opts: StartOptions, account: BotAccount): Credentials {
  return {
    email: opts.email,
    password: opts.password,
    totpSecret: opts.totpSecret || configuredTotp(account) || undefined,
    // A Zoom account that signs in with Microsoft answers Microsoft's pages
    // with the Microsoft account's own stored credentials, never Zoom's, and
    // only in an unattended re-auth (storedCredentials). A Connect someone is
    // watching never types a stored secret into a browser they can inspect:
    // Microsoft's password page goes to them, as in Teams' own Connect.
    microsoft: opts.unattended ? opts.microsoft : undefined,
  };
}

/**
 * What to keep after a successful sign-in. The password is kept only when the
 * admin opted in ("keep the password"). A 2FA key is kept whenever one was
 * entered this sign-in: typing it is itself the intent to have the bot answer
 * 2FA from now on, and Teams has no password toggle to gate it behind.
 */
function rememberOf(opts: StartOptions): Session["remember"] {
  const password = opts.remember && opts.password ? opts.password : undefined;
  const totpSecret = opts.totpSecret || undefined;
  if (!password && !totpSecret) return undefined;
  return { password: password ?? "", totpSecret };
}

/** Type a one-time code into the live sign-in. False when it is not waiting for one. */
export function submitConnectCode(code: string): boolean {
  return session?.driver.submitCode(code) ?? false;
}

/** Bring up the login session. Idempotent: returns the running one if present. */
export async function startConnect(
  account: BotAccount = "google",
  opts: StartOptions = {},
): Promise<{ startedAt: number }> {
  // A teardown in flight still holds the display and the profile; wait for it.
  // A teardown that failed is that session's problem, not this one's.
  while (stopping) await stopping.catch(() => {});
  if (session) {
    if (session.account !== account) {
      throw new Error(`The ${ACCOUNT_LABEL[session.account]} sign-in is still open: finish it first.`);
    }
    // Same account again: a new attempt (after a wrong password, or switching
    // to the live browser) in the browser that is already up.
    session.email = opts.email;
    session.remember = rememberOf(opts);
    await session.driver.start(credsOf(opts, account));
    return { startedAt: session.startedAt };
  }
  if (starting) throw new Error("Connect session is already starting");
  starting = true;
  // A person's Connect of an account on the shared volume holds its
  // cross-replica lease for the whole session, so another replica's keeper
  // can't open the same profile under it. The keeper's own unattended run
  // already holds it (server.ts reserve).
  let sharedLease = false;
  // Nothing is reachable by stopConnect until `session` is assigned at the very
  // end, so a throw before that would strand whatever is already up — and a
  // stranded Xvfb is not a slow leak here: it still holds :99, so the next
  // startConnect hits a *live* owner and refuses the display for good (see
  // display.ts's reapStaleDisplay). Unwind acquisitions in reverse instead.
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
      // The browser the meetings join in (worker/real.ts browserChannelFor), so
      // the signed-in profile is written by the same Chrome that reads it.
      channel: "chrome",
      extraArgs: ["--start-maximized", `--window-size=${screen.split("x").slice(0, 2).join(",")}`],
    });
    teardown.push(() => context.close().catch(() => {}));
    const page = context.pages()[0] ?? (await context.newPage());

    // A Google Connect starts from a clean slate. The profile is the bot's ONE
    // identity, but Google keeps every login it has ever seen side by side and
    // Meet opens the first. A leftover login made
    // ServiceLogin land straight on myaccount.google.com as that account, so
    // the driver saw "signed in", recorded the address the admin typed, and the
    // bot kept joining as the stale one. With the cookies gone the sign-in has
    // to happen, and what is stored is the account that was typed.
    if (account === "google") await context.clearCookies();

    // A Zoom account that signs in with Microsoft: lend the browser the Teams
    // account's lasting Microsoft sign-in first (same address only), so the
    // Microsoft hop answers itself instead of waiting on a person.
    if (account === "zoom") await seedMicrosoftSession(context, opts.email || connectedEmail("zoom") || config.zoomEmail);

    // An unattended re-auth (the session keeper) has no one watching, so it
    // runs the same headful browser on Xvfb but streams nothing.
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
      // Don't report the session up until the page's iframe can actually load.
      await waitForPort(noVncPort);
    }

    // Unattended runs end themselves (reconnectUnattended watches the driver),
    // but keep a shorter idle guard than the interactive one as a backstop.
    // The unattended guard fires after reconnectUnattended's own deadline, so
    // the deadline (which waits for the teardown) always ends the run first.
    const idleMs = opts.unattended ? UNATTENDED_IDLE_MS : config.connect.idleTimeoutSec * 1000;
    const idleTimer = setTimeout(() => void stopConnect(), idleMs);
    idleTimer.unref?.();

    // While the admin works through the login, keep the sign-in marker current
    // from the live browser's cookies — so the app's Connect page flips to
    // "connected" as soon as the sign-in actually lands, not just at stop.
    const sessionPoll = setInterval(() => void syncMarker(context, account), 15_000);
    sessionPoll.unref?.();

    // Ownership passes to stopConnect from here — drop the stack so the catch
    // below can't tear down a session that is now live and being handed back.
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
    // The lease (this Connect's, or the keeper's from server.ts reserve) was
    // stamped before setup, which can take minutes on a loaded host; re-stamp
    // it so the hold outlasts the idle timer armed above plus the teardown.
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

/**
 * The driver saw a confirmed session: keep what the admin asked to keep, then
 * close the browser exactly as Done would. Nobody has to click anything.
 */
async function finishSignedIn(): Promise<void> {
  const s = session;
  if (!s) return;
  if (s.email) writeConnectedEmail(s.account, s.email);
  // This instance uses the remembered credentials from now on; the app saves
  // them to Settings → Install, which the rest of the fleet reads at its next
  // start. The 2FA key, when given, lets a later unattended sign-in answer the
  // authenticator challenge by itself.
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

/**
 * The teardown in flight, if any. `session` is cleared the moment a stop
 * begins, but the browser is only off the profile once this resolves.
 */
let stopping: Promise<void> | null = null;

/**
 * How long each teardown step may take. A wedged Chrome must not hold
 * `stopping` (and with it the keeper, meeting dispatch and Connect on this
 * replica) for good; past this the teardown carries on and releases the lease.
 */
const TEARDOWN_STEP_MS = 30_000;
/** A lease's hold beyond the idle timer: two teardown steps and some slack. */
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

/**
 * Tear the login session down, flushing the profile (so the sign-in persists).
 * With no session open it returns the teardown already in flight, so awaiting
 * it always means the browser has closed.
 */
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
  // Final ground-truth check against the live browser: did the sign-in actually
  // happen? Persists the verdict as the profile's marker (see profile.ts).
  await bounded(`${s.account} sign-in check`, syncMarker(s.context, s.account));
  // A confirmed sign-in is also stamped where the host can stat it — the
  // last-auth file `foxden doctor` ages against the session wall. That wall is
  // Google's; a Zoom or Teams sign-in says nothing about it.
  await bounded(`${s.account} browser close`, s.context.close()); // closing Chromium writes the profile to disk
  // The live check above reads the open browser. What the fleet uses is the
  // profile on disk, and a browser can drop the session as it closes (Debian's
  // Chromium did: Connect said connected, every Meet join
  // went in as a guest). Ask Google again from the saved profile; only a
  // session that survived the close counts as connected or gets published.
  if (s.account === "google" && profileHasSession()) {
    const survived = await probeAccountSession("google");
    if (survived === false) {
      clearSignedInMarker();
      console.warn("[connect] google sign-in did not survive the browser closing; not connected, not published");
    }
  }
  if (s.account === "google") recordLastAuth(profileHasSession());
  // Only now, with the profile written and the browser gone, may another
  // replica open it.
  if (s.sharedLease && isSharedAccount(s.account)) unlockSharedAccount(s.account);
  kill(s.novnc);
  kill(s.x11vnc);
  kill(s.xvfb);
  console.log(`[connect] ${s.account} login session stopped (connected=${profileHasSession(s.account)})`);
  // The Zoom and Teams profiles already sit on the shared master volume —
  // nothing to publish.
  if (s.account !== "google") return;
  // Publish a fresh sign-in to the shared master so the rest of the fleet picks
  // it up automatically before their next meeting — no manual re-seeding.
  await exportProfileToMaster();
}

/** What an unattended sign-in stopped on, for the log. Never a credential. */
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

/**
 * The credentials stored for an account, for an unattended sign-in. The email
 * comes from the last successful connect (the profile's `.account-email`), or
 * from config for Zoom; the password and 2FA key from config. Never logged.
 */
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
      // A password Microsoft already refused is not typed again until it changes.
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
 * Whether an account can be signed back in without a person: a stored password
 * and the email to type it against. (A 2FA key alone is not enough: it answers
 * the second factor, not the first.) A Zoom account that signs in with
 * Microsoft needs no password of its own when the Teams account is the same
 * address: the re-auth borrows Teams' Microsoft sign-in (microsoftSession.ts).
 */
export function hasStoredCredentials(account: BotAccount): boolean {
  const c = storedCredentials(account);
  if (!c.email) return false;
  if (c.password) return true;
  return account === "zoom" && sameMicrosoftIdentity(c.email);
}

/**
 * The accounts worth maintaining on this box: any that holds a confirmed
 * session, or has stored credentials to restore one. An account nobody has
 * connected and left no credentials for is left alone.
 */
export function keeperAccounts(): BotAccount[] {
  const all: BotAccount[] = ["google", "zoom", "teams"];
  return all.filter((a) => profileHasSession(a) || hasStoredCredentials(a));
}

/** Validate a stored 2FA key once, so a broken one is a warning, not silent failures. */
export function configuredTotpUsable(account: BotAccount): boolean {
  const secret = storedCredentials(account).totpSecret;
  return !secret || isTotpKey(secret);
}

/** One unattended sign-in gets this long to conclude before we give up and tear it down. */
const UNATTENDED_DEADLINE_MS = 150_000;
/** The unattended idle backstop: past the deadline, so the deadline always ends the run. */
const UNATTENDED_IDLE_MS = UNATTENDED_DEADLINE_MS + 30_000;

/**
 * How long the keeper holds a shared account's cross-replica lease for one
 * check: the probe, an unattended sign-in up to its deadline, and teardown.
 */
export const KEEPER_LEASE_MS = UNATTENDED_DEADLINE_MS + 150_000;

/**
 * Sign an account back in with its stored credentials, no person involved.
 * Reuses the Connect driver (headful on Xvfb, no VNC); a confirmed sign-in
 * publishes to the fleet master exactly as an interactive Connect does. Returns
 * what happened so the keeper can schedule the next look.
 *
 * `busy` when the profile is held (the caller usually checks first, but a
 * meeting can start in between); `needs_person` when the sign-in wants a human
 * (captcha, SSO, a page we don't drive) or no credentials are stored.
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
        // The driver confirmed a session and finishSignedIn is tearing it
        // down. Wait for the browser to close (it writes the marker and the
        // cookies) before reading the verdict or letting the caller release
        // the lease.
        await stopConnect().catch(() => {});
        return profileHasSession(account) ? "reauthed" : "needs_person";
      }
      const state = s.driver.state;
      if (state.phase === "signed_in") {
        // onDone is about to stop it; let the next tick observe the teardown.
      } else if (waitsOnPerson(state)) {
        // A person would be needed (a page to finish, a phone to approve on,
        // a code to read off one), and there is none.
        console.warn(`[connect] ${account} unattended re-auth needs a person: ${describeWait(state)}`);
        return "needs_person";
      }
      await sleep(1000);
    }
    return "error"; // timed out
  } finally {
    // Tear down whatever is still open, or wait out the teardown already in
    // flight: the caller releases the lease as soon as this returns.
    await stopConnect().catch(() => {});
  }
}
