/**
 * `foxden login`: sign this machine in against Codefox Admin via RFC 8628's
 * device authorization grant: print a code, the operator approves it in a browser,
 * poll for a token. Nothing typed here authenticates anybody: no password is
 * asked for and there is nothing to phish. The token lands in
 * `~/.config/foxden/credentials.json` at 0600 (see `auth/credentials.ts`'s sudo trap).
 */
import { RealFs } from "../ports/fs.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import {
  IssuerError,
  pollForToken,
  requestDeviceCode,
  whoAmI,
  type FetchLike,
} from "../adapters/issuer.ts";
import {
  DEFAULT_ISSUER,
  issuerProblem,
  readCredentials,
  writeCredentials,
} from "../auth/credentials.ts";
import { processCapabilities, type Capabilities } from "../term/capabilities.ts";
import { statusLine } from "../term/live.ts";
import { motion } from "../term/motion.ts";
import { paint } from "../term/render.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { emitHelp, flagFailure, GLOBAL_FLAGS } from "../term/usage.ts";
import { splitTarget } from "../target.ts";
import { sleep as defaultSleep } from "../term/sleep.ts";
import { sudoUser } from "../sudo.ts";

/** The longest a dropped poll adds to the issuer's interval before the next try. */
const MAX_TRANSIENT_BACKOFF_MS = 30_000;

const USAGE =
  "foxden login: usage: foxden login [--issuer <origin>] [--insecure-issuer] [--no-browser] [--json]";

/** The `--help` page; a mistyped flag gets only the usage line above. */
const HELP = [
  USAGE,
  "",
  "Options",
  "  --issuer <origin>       the console to sign in to, where your Codefox Admin runs; https only",
  "  --insecure-issuer       allow a plain-http issuer, for a local console",
  "                          you are developing against, never for a real one",
  "  --no-browser            print the address instead of opening it, which is",
  "                          what a server with no desktop wants anyway",
  "  --json                  one JSON document on stdout, prose on stderr",
  "",
  "Examples",
  "  foxden login                sign this machine in; approve it in a browser",
  "  foxden login --no-browser   the same, without opening anything here",
  "  foxden logout               forget and revoke the token on this machine",
  "",
  "  Run again when already signed in and it names the account rather than",
  "  starting over; `foxden logout` first is how you switch to another one.",
  "",
  "What it does",
  "  Signs this machine in against the Codefox console, so commands that need",
  "  an identity (`foxden assistant`, `foxden update foxden`) have one. It prints a",
  "  short code and an address; you open that address in a browser you are",
  "  already signed in to and approve the code. Nothing typed into this",
  "  terminal signs you in: this command never asks for a password, so there",
  "  is nothing here for anyone to phish.",
  "",
  "  Approve a code only while you are looking at it here. A code someone",
  "  read to you over a call is somebody else's sign-in.",
  "",
  "What it saves",
  "  ~/.config/foxden/credentials.json, readable only by you: the token, the",
  "  address it came from, your email, and when it expires. Run it as",
  "  yourself, never under sudo: under sudo the token would land in root's",
  "  home, where your own foxden cannot read it, and the command refuses.",
].join("\n");

export interface LoginDeps {
  fs?: FsPort;
  runner?: CommandRunner;
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
  /** Injected so tests do not wait in real time. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Terminal override for tests needing a live tier, plus the spinner's writer. */
  caps?: Capabilities;
  write?: (s: string) => void;
}

interface ParsedArgs {
  issuer: string;
  /** `--insecure-issuer`, and only from argv: see `issuerProblem`. */
  insecure: boolean;
  browser: boolean;
  json: boolean;
  help: boolean;
  error?: string;
}

function parseArgs(args: string[], env: Record<string, string | undefined>): ParsedArgs {
  const parsed: ParsedArgs = {
    issuer: env.FOXDEN_ISSUER || DEFAULT_ISSUER || "",
    insecure: false,
    browser: true,
    json: false,
    help: false,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "login") continue;
    else if (arg === "--issuer") {
      const value = args[++i];
      if (!value) parsed.error = "--issuer needs a value";
      else parsed.issuer = value;
    } else if (arg?.startsWith("--issuer=")) parsed.issuer = arg.slice("--issuer=".length);
    else if (arg === "--insecure-issuer") parsed.insecure = true;
    else if (arg === "--no-browser") parsed.browser = false;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--help" || arg === "-h") parsed.help = true;
    // Global booleans are `capabilities.ts`'s to read (`--no-anim` exited 2 here).
    // `--host` is refused on purpose below, after the flag gate.
    else if (arg !== undefined && GLOBAL_FLAGS.valued.includes(arg)) i++;
    else if (arg?.startsWith("-") && !GLOBAL_FLAGS.boolean.includes(arg)) parsed.error = `unknown option '${arg}'`;
  }
  parsed.issuer = parsed.issuer.replace(/\/+$/, "");
  // A build with no default console (every one but Codefox's own release) signs in only where it is told to.
  if (parsed.issuer === "" && !parsed.error && !parsed.help) {
    parsed.error = "no console to sign in to: pass --issuer <origin> (where your Codefox Admin runs), or set FOXDEN_ISSUER";
    return parsed;
  }
  // The issuer is the update channel (self-update pulls the binary and SHA256SUMS
  // from it), so it is validated; `--insecure-issuer` is argv-only, so FOXDEN_ISSUER
  // alone cannot point this anywhere but an https origin.
  const problem = issuerProblem(parsed.issuer, parsed.insecure);
  if (problem && !parsed.error) {
    parsed.error =
      env.FOXDEN_ISSUER && !args.some((a) => a === "--issuer" || a?.startsWith("--issuer="))
        ? `FOXDEN_ISSUER is set to something this command refuses: ${problem}`
        : problem;
  }
  return parsed;
}

/** The approval URL, or null. Server-chosen, and once handed to `open`/`xdg-open`
 * verbatim (`file:///…`, a bare path, a `-`-leading value hitting `open -a`), so it
 * must be an http(s) URL at the issuer's own origin. */
export function approvalUrl(issuer: string, candidate: string): string | null {
  let url: URL;
  let base: URL;
  try {
    url = new URL(candidate);
    base = new URL(issuer);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.origin !== base.origin) return null;
  return url.toString();
}

/** Opens the approval URL when there is a desktop; failure is never an error. */
async function openBrowser(runner: CommandRunner, platform: string, issuer: string, candidate: string, caps: Capabilities): Promise<void> {
  const url = approvalUrl(issuer, candidate);
  if (!url) {
    // Not swallowed: an issuer pointing this machine elsewhere is worth a line.
    note(
      `foxden login: ${issuer} asked this machine to open '${candidate}', which is not a page at ${issuer};\n` +
        "  not opening it. Use the address printed above.", undefined, caps,
    );
    return;
  }
  // `--` on macOS's `open` only; `xdg-open` rejects it as unknown.
  const argv = platform === "darwin" ? ["open", "--", url] : ["xdg-open", url];
  await runner.run(argv, { timeoutMs: 5_000 }).catch(() => {});
}

export async function run(args: string[], deps: LoginDeps = {}): Promise<number> {
  const env = deps.env ?? {};
  const fs = deps.fs ?? new RealFs();
  const runner = deps.runner ?? new LocalRunner(env);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;

  const caps = deps.caps ?? processCapabilities(args, env);
  const parsed = parseArgs(args, env);
  if (parsed.help) {
    return emitHelp(args, "login", HELP, caps);
  }
  const badFlag = flagFailure("foxden login", args, caps, {
    boolean: ["--no-browser", "--insecure-issuer"],
    valued: ["--issuer"],
  });
  if (badFlag !== null) return badFlag;
  if (parsed.error) {
    return failJson(parsed.json, `foxden login: ${parsed.error}.\n  → foxden login --help   the options this command takes`, { caps });
  }
  // `main` leaves `--host` in argv: the token lands where foxden runs, never on a box.
  if (splitTarget(args).host !== undefined) {
    return failJson(
      parsed.json,
      "foxden login: --host operates a remote server, and signing in is about this machine; the token lives here.\n" +
        "  → foxden login   the same, without --host", { caps },
    );
  }

  // Under sudo $HOME is root's: refuse rather than hide a credential in /root.
  if (sudoUser(env, process.getuid?.()) !== null) {
    return failJson(
      parsed.json,
      "foxden login: run this as yourself, not under sudo; the token belongs to your account,\n" +
        "  and under sudo it would be saved into root's home where your own foxden cannot read it.\n" +
        "  → foxden login   as yourself, without sudo", { caps },
    );
  }

  const existing = await readCredentials(fs, env, caps);
  if (existing && existing.issuer === parsed.issuer) {
    const who = await whoAmI(fetchImpl, parsed.issuer, existing.token).catch(() => null);
    if (who) {
      if (parsed.json) emitJson({ signedIn: true, email: who.email, issuer: parsed.issuer });
      else note(`Already signed in as ${who.email}. Run \`foxden logout\` first to switch.`, undefined, caps);
      return 0;
    }
  }

  let device;
  try {
    device = await requestDeviceCode(fetchImpl, parsed.issuer);
  } catch (error) {
    // The one refusal helper: the `→` line plus the `--json` document.
    return failJson(
      parsed.json,
      `foxden login: ${error instanceof IssuerError ? error.message : String(error)}.\n` +
        `  → foxden login --issuer <origin>   sign in against the console you can reach (this one: ${parsed.issuer})`,
      { code: 1, caps },
    );
  }

  if (parsed.json) {
    // Machine mode still owes the human half: an agent hands the code to a person.
    emitJson({
      signedIn: false,
      userCode: device.userCode,
      verificationUri: device.verificationUri,
      expiresIn: device.expiresInSeconds,
    });
  } else {
    note("", undefined, caps);
    note(`  Sign in at   ${paint(caps, device.verificationUri, "url")}`, undefined, caps);
    note(`  Your code    ${paint(caps, device.userCode, "accent")}`, undefined, caps);
    note("", undefined, caps);
    note(paint(caps, "  Only approve a code you are looking at right here.", "dim"), undefined, caps);
    note("", undefined, caps);
  }

  if (parsed.browser && !parsed.json) {
    await openBrowser(runner, caps.platform, parsed.issuer, device.verificationUriComplete, caps);
  }

  const deadline = now() + device.expiresInSeconds * 1000;
  let intervalMs = device.intervalSeconds * 1000;
  // A dropped poll is not a refusal: the code stays valid until `deadline`, so a
  // network blip or a 5xx doubles the wait (capped) and polls again.
  let backoffMs = 0;

  // Otherwise silent for the whole device-code window; `motion()` is passed because
  // `caps` alone cannot see `--no-anim`.
  const waiting = parsed.json ? null : statusLine(caps, "waiting for you to approve it", {
    motion: motion(caps, args, env),
    ...(deps.write ? { write: deps.write } : {}),
  });
  const stopWaiting = (): void => waiting?.stop();
  const remaining = (): string => {
    const seconds = Math.max(0, Math.round((deadline - now()) / 1000));
    const minutes = Math.floor(seconds / 60);
    const left = `${minutes}:${String(seconds % 60).padStart(2, "0")} left`;
    return backoffMs > 0
      ? `${parsed.issuer} did not answer, retrying (${left})`
      : `waiting for you to approve it (${left})`;
  };

  while (now() < deadline) {
    waiting?.update(remaining());
    await sleep(intervalMs + backoffMs);
    const outcome = await pollForToken(fetchImpl, parsed.issuer, device.deviceCode, hostLabel(env));
    if (outcome.kind !== "transient") backoffMs = 0;

    switch (outcome.kind) {
      case "pending":
        continue;
      case "transient":
        backoffMs = Math.min(MAX_TRANSIENT_BACKOFF_MS, backoffMs === 0 ? intervalMs : backoffMs * 2);
        continue;
      case "slow_down":
        // RFC 8628 §3.5: back off by five seconds and keep the new interval.
        intervalMs += 5_000;
        continue;
      case "denied":
        stopWaiting();
        return failed(parsed.json, "foxden login: that sign-in was denied.", caps);
      case "expired":
        stopWaiting();
        return failed(parsed.json, "foxden login: the code expired.", caps);
      case "error":
        stopWaiting();
        return failed(parsed.json, `foxden login: ${outcome.message}`, caps);
      case "issued": {
        stopWaiting();
        await writeCredentials(fs, env, {
          token: outcome.token,
          issuer: parsed.issuer,
          email: outcome.email,
          expiresAt: outcome.expiresAt,
          // Recorded, or later commands read this http issuer back as "signed out".
          ...(parsed.insecure ? { insecure: true as const } : {}),
        });
        if (parsed.json) emitJson({ signedIn: true, email: outcome.email, issuer: parsed.issuer });
        else {
          note(`Signed in as ${paint(caps, outcome.email, "heading")}.`, undefined, caps);
          note("  → foxden install   pick apps, rent or name a server, install", undefined, caps);
        }
        return 0;
      }
    }
  }

  stopWaiting();
  if (backoffMs > 0) {
    return failed(parsed.json, `foxden login: ${parsed.issuer} stopped answering before the code expired.`, caps);
  }
  return failed(parsed.json, "foxden login: timed out waiting for approval.", caps);
}

/** A failure after the code was shown. Under `--json` this is the run's SECOND
 * document and the one saying how the wait ended: callers read the last line. */
function failed(json: boolean, message: string, caps: Capabilities): number {
  return failJson(json, `${message}\n  → foxden login   start again with a new code`, { code: 1, caps });
}

/** The token's label in the console. Hostname only: no username, no path. */
function hostLabel(env: Record<string, string | undefined>): string | undefined {
  return env.HOSTNAME || undefined;
}
