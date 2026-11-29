/**
 * `foxden connect`: point foxden at the VPS it will install onto and operate.
 * Flags: see USAGE below. Name the box, prove it can be reached, remember it;
 * every later command runs there over SSH until `foxden connect forget` (see
 * `src/connection.ts`). An explicit `--host` still wins.
 * **Key auth only** (`BatchMode=yes`): foxden never types a password. The probe
 * is what every command makes on a remote box: `id -u`, then `sudo -n true`
 * for a non-root user: plus `uname` and the install-dir check.
 * Drawn as the M4 ladder (`term/ladder.ts`); the first three rungs settle off
 * the one `id -un` exchange, the rest are one probe each. Silent under `--json`.
 */
import { releaseCloudNames } from "../cloud/providers/index.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import { homeDir } from "../auth/credentials.ts";
import { SshFs } from "../adapters/ssh-fs.ts";
import { muxHost, parseHost, SshRunner } from "../adapters/ssh-runner.ts";
import {
  connectionPath,
  readConnection,
  savedAge,
  isBoxName,
  saveBox,
} from "../connection.ts";
import { loadManifest } from "../manifest/load.ts";
import { describeSshHost, likelyServers, readSshHosts, type SshConfigHost } from "../ssh-config.ts";
import { discoverBoxes, type BoxCandidate } from "../box-discovery.ts";
import { isOffline } from "../network.ts";
import {
  classifyFailure,
  createKey,
  normalizeSpec,
  hostFingerprint,
  localPublicKeys,
  type Failure,
} from "../ssh-onboard.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { RunnerError, type CommandRunner } from "../ports/runner.ts";
import { gatherHostFacts, hostProfileLine, type HostFacts } from "../adapters/host-facts.ts";
import { processCapabilities, type Capabilities, type Env } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { ladder, ladderIsLive, type Ladder, type LadderDeps } from "../term/ladder.ts";
import { motion } from "../term/motion.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { emitHelp, flagFailure, GLOBAL_FLAGS as SHARED_GLOBALS, truncateArg } from "../term/usage.ts";
import { paint } from "../term/render.ts";
import { cancelled, clackAsk, type Choice } from "../term/ask.ts";
import { installedProducts } from "./resolve-product.ts";

/** `connect --help`. Long on purpose: this substance lived only in the private
 * repo's README, which a customer with a downloaded binary never sees: leaving
 * the one command that asks a security question unexplained (audit TASKS 1.17). */
const USAGE =
  "foxden connect: usage: foxden connect [[user@]host[:port]] [--identity <key>] " +
  "[--jump <user@bastion>] [--name <name>] [--trust-host-key] [--where] [--json]";

/** The full page, `--help` only; a mistyped flag gets the usage line above. */
const HELP = [
  USAGE,
  "",
  "  foxden connect deploy@203.0.113.7   name the box; every later command runs THERE",
  "  foxden connect                      on a terminal: pick a box this machine already knows, type one,",
  "                                      or rent a new one (foxden cloud)",
  "  foxden connect --where              which box foxden is pointed at, and when that was saved",
  "  foxden connect forget               forget it; no box is connected until you name one again",
  "",
  "What it needs",
  "  An address someone gave you (deploy@203.0.113.7, vps.example.com, or an",
  "  alias out of ~/.ssh/config) and an SSH key on this machine. There is no",
  "  password: foxden never asks for one and could not use one if you had it.",
  "",
  "Where the list comes from",
  "  Read on this machine, never sent anywhere: ~/.ssh/config (Includes",
  "  followed), the ssh lines in your shell history (user, port and -i key",
  "  kept, everything else ignored), and the servers on your Hetzner Cloud",
  "  (hcloud) or DigitalOcean (doctl) account when that CLI is signed in.",
  "  --offline skips the two CLIs.",
  "",
  "What it asks",
  "  The first time this machine meets a server, it shows you the server's",
  "  fingerprint (SHA256:…) and asks whether that matches what you were told.",
  "  Whoever set the server up can read you the same line. Nothing is trusted",
  "  silently, because saying yes to the wrong server hands the connection to",
  "  whoever answered. --trust-host-key answers that question ahead of time,",
  "  for a script or a second machine.",
  "",
  "  If this machine has no key, connect offers to make one (ed25519, no",
  "  passphrase, ~/.ssh/id_ed25519). If the box does not know this machine",
  "  yet, connect prints the one line to send to whoever runs the box: the",
  "  public half, safe to paste into a chat. foxden cannot install it for",
  "  you: putting it there is exactly the permission being asked for.",
  "",
  "What it saves",
  "  ~/.config/foxden/connection.json, readable only by you: the address, the",
  "  identity file's path, and the time. No secret: your key stays where you",
  "  keep it. Every later command reads that file, so it is worth checking",
  "  with --where before anything that changes the box.",
  "",
  "Options",
  "  --identity <file>       the private key to sign with: a path, not the key's contents",
  "  --jump <user@bastion>   reach the box through a bastion; ssh's own -J, chains allowed",
  "  --trust-host-key        the fingerprint question, answered ahead of time",
  "  --name <name>           what `foxden connect use` and --box call it (default: the host)",
  "  --where                 print the saved box and its age; connects to nothing",
  "  --json                  one JSON document on stdout, prose on stderr",
].join("\n");

/** CLI-wide flags (usage.ts's list), so `connect --no-anim` is not refused. */
const GLOBAL_FLAGS = new Set(SHARED_GLOBALS.boolean.filter((f) => f !== "--json"));

export interface ConnectDeps {
  /** The LOCAL runner that spawns `ssh`; the box is reached through it. */
  localRunner?: CommandRunner;
  /** The LOCAL filesystem the connection file is written to. */
  fs?: FsPort;
  env?: Record<string, string | undefined>;
  /** The terminal `main` resolved once (plan §10b). */
  caps?: Capabilities;
  /** Test seam: defaults to clack's text prompt. `initial` pre-fills. */
  prompt?: (message: string, initial?: string) => Promise<string | symbol>;
  /** Test seam: clack's confirm, for the "is this your server?" question. */
  confirm?: (message: string) => Promise<boolean | symbol>;
  /** Test seam: the boxes this machine knows (`box-discovery.ts`). */
  discover?: () => Promise<BoxCandidate[]>;
  /** Test seam: defaults to clack's select, for the known-boxes picker. */
  choose?: (opts: { message: string; options: ReadonlyArray<Choice> }) => Promise<string | symbol>;
  now?: () => Date;
  /** Test seam: the terminal the ladder draws on. Defaults to stderr. */
  terminal?: { caps: Capabilities } & LadderDeps;
  /** Test seam: "rent a new server": `foxden cloud`'s wizard, which saves the box it rents. `args` are the
   * switches it carries (`--offline`, `--no-anim`, init's `--products`); `next` is who goes on after it. */
  rent?: (caps: Capabilities, env: Record<string, string | undefined>, args: string[], next: "init" | "say") => Promise<number>;
  /** Set by init's connect-first: init installs next, on the box picked here, so a server rented here is sized
   * for init's own `--products`, and ends without next-step lines. */
  forInit?: { products?: string };
}

/** The six rungs, in the order the probes run. */
const CONNECT_STEPS = [
  { id: "reach", label: "reach" },
  { id: "auth", label: "authenticate" },
  { id: "whoami", label: "who am I" },
  { id: "sudo", label: "can I sudo" },
  { id: "runs", label: "what runs here" },
  { id: "installed", label: "what is installed" },
] as const;

/** The ladder's non-live tier for `connect`: nothing. */
const noop = (): void => {};
const muteSub = { done: noop, fail: noop };
const muteLadder: Ladder = { start: noop, update: noop, sub: () => muteSub, progress: noop, done: noop, fail: noop, skip: noop, stop: noop };

interface ParsedArgs {
  /** An explicit `--host`, which this command refuses (see `run`). */
  hostFlag?: string;
  host?: string;
  identity?: string;
  /** A jump-host chain not (yet) in ~/.ssh/config. ssh's own `-J`. */
  jump?: string;
  json: boolean;
  help: boolean;
  /** Answer "is this the right server?" up front, for a script. */
  trustHostKey: boolean;
  /** `--name`: what `connect use` and `--box` call the box. */
  name?: string;
  /** `--where`: report the saved box and stop. Reaches no network. */
  where: boolean;
  error?: string;
}

const VALUED = ["--identity", "--jump", "--name"] as const;

function parseArgs(args: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { json: false, help: false, trustHostKey: false, where: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const valued = VALUED.find((f) => arg === f || arg.startsWith(`${f}=`));
    if (arg === "connect") continue;
    else if (valued !== undefined) {
      const value = arg === valued ? args[++i] : arg.slice(valued.length + 1);
      if (arg === valued && !value) parsed.error = `${valued} needs a value`;
      else parsed[valued.slice(2) as "identity" | "jump" | "name"] = value;
    }
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--trust-host-key") parsed.trustHostKey = true;
    else if (arg === "--where") parsed.where = true;
    else if (arg === "--verbose") continue;
    else if (arg === "--help" || arg === "-h") parsed.help = true;
    // The box is the word after `connect`, so `--host` is refused below:
    // `connect --where --host a@b` used to answer as if nothing was typed.
    else if (arg === "--host") { parsed.hostFlag = args[++i] ?? ""; }
    else if (arg.startsWith("--host=")) parsed.hostFlag = arg.slice("--host=".length);
    // Capability flags are global; accepting them is what makes
    // `connect --interactive` reach the picker from CI.
    else if (GLOBAL_FLAGS.has(arg)) continue;
    else if (arg.startsWith("-")) parsed.error = `unknown option '${arg}'`;
    else if (parsed.host === undefined) parsed.host = arg;
    else parsed.error = `unexpected argument '${arg}'`;
  }
  return parsed;
}

/** What `foxden connect` found, in the shape `--json` prints. */
export interface Probe {
  host: string;
  identity: string | null;
  /** The remote user, and how root is reached from it. */
  user: string;
  access: "root" | "sudo" | "none";
  /** `uname -srm`, or null when the box would not say. */
  os: string | null;
  /** Manifest ids with an install dir on the box, in catalog order. */
  installed: string[];
  /** OS/init/pkg/arch/runtime snapshot; null only if the probe failed. */
  hostFacts: HostFacts | null;
}

/** Reaches the box and reports; throws with ssh's own message when it cannot.
 * An unreachable host is an error, never a saved connection. */
/** A connection that did not happen, with ssh's words AND their meaning. */
export class ConnectFailure extends Error {
  constructor(
    message: string,
    readonly failure: Failure,
    readonly stderr: string,
  ) {
    super(message);
    this.name = "ConnectFailure";
  }
}

export async function probeHost(
  spec: string,
  identity: string | undefined,
  localRunner: CommandRunner,
  /** The run's environment (plan §10b): never the process. */
  env: Env,
  /** `caps.platform`: ssh multiplexing is off on Windows (see `muxHost`). */
  platform: string,
  trustHostKey = false,
  jump?: string,
  rungs?: Ladder,
): Promise<Probe> {
  const parsed = parseHost(spec);
  if (!parsed) {
    throw new Error(
      `"${spec}" does not look like a server address. One usually looks like ` +
        "deploy@203.0.113.7, or vps.example.com: the name or number someone gave you.",
    );
  }
  if (identity !== undefined) parsed.identity = identity;
  if (trustHostKey) parsed.acceptNewHostKey = true;
  if (jump !== undefined && jump !== "") parsed.proxyJump = jump;
  // Four round trips sharing one connection.
  const runner = new SshRunner(muxHost(parsed, env, platform), localRunner);

  // The first exchange is ssh itself: no route, refused key, unknown host under
  // BatchMode all land in stderr in ssh's own words.
  rungs?.start("reach");
  let who;
  try {
    who = await runner.runUnprivileged(["id", "-un"], { timeoutMs: 20_000 });
  } catch (err) {
    rungs?.fail("reach", "reach");
    if (err instanceof RunnerError && err.kind === "spawn") {
      throw new Error("ssh is not installed on this machine (or not on $PATH), so no box can be reached.");
    }
    throw err;
  }
  if (who.code !== 0) {
    const failure = classifyFailure(who.stderr);
    // A refused key means ssh got there: rung one held, rung two gave.
    if (failure.kind === "no-permission") {
      rungs?.done("reach");
      rungs?.fail("auth", "authenticate");
    } else rungs?.fail("reach", "reach");
    throw new ConnectFailure(`could not connect to ${spec}`, failure, who.stderr);
  }
  // Both ran on a box foxden cannot vouch for and both are printed: cleaned
  // here at the boundary (audit 17 §F5, `term/untrusted.ts`).
  const user = stripEscapes(who.stdout).trim() || parsed.destination;
  rungs?.done("reach");
  rungs?.done("auth");
  rungs?.done("whoami", `who am I: ${user}`);

  rungs?.start("sudo");
  const access = await runner.accessLevel();
  rungs?.done("sudo", `can I sudo: ${access === "root" ? "I am root" : access === "sudo" ? "yes, without a password" : "no"}`);

  rungs?.start("runs");
  const uname = await runner.run(["uname", "-srm"], { timeoutMs: 15_000 }).catch(() => null);
  const remoteFs = new SshFs(runner);
  // One-round-trip host profile; host-facts.ts readers degrade to `unknown`.
  const host = await gatherHostFacts({ runner, fs: remoteFs, probeEgress: false, timeoutMs: 15_000 }).catch(() => null);
  const os = uname && uname.code === 0 ? stripEscapes(uname.stdout).trim() : null;
  rungs?.done("runs", os ? `what runs here: ${os}` : undefined);

  rungs?.start("installed");
  const installed = await installedProducts(remoteFs).catch(() => [] as string[]);
  rungs?.done(
    "installed",
    `what is installed: ${installed.length ? installed.map((id) => loadManifest(id).name).join(", ") : "nothing yet"}`,
  );

  return {
    host: spec,
    identity: identity ?? null,
    user,
    access,
    os,
    installed,
    hostFacts: host,
  };
}

/** Several `note` lines at once; `note` wraps line by line, so the text is the same. */
function say(caps: Capabilities, ...lines: string[]): void {
  note(lines.join("\n"), undefined, caps);
}

function cancelledExit(caps: Capabilities): number {
  note("foxden connect: cancelled; nothing changed.", undefined, caps);
  return 130;
}

function accessLine(probe: Probe): string {
  if (probe.access === "root") return `${probe.user}: full control of that server (root)`;
  if (probe.access === "sudo") return `${probe.user}: with administrator rights when needed (passwordless sudo)`;
  return (
    `${probe.user}: WITHOUT administrator rights, so installing and most operating will fail. ` +
    "Whoever runs the server can grant them (connect as root, or NOPASSWD sudo)."
  );
}

function installedLine(installed: string[]): string {
  if (installed.length === 0) return "nothing installed yet";
  return `${installed.map((id) => loadManifest(id).name).join(", ")} installed`;
}

export async function run(args: string[], deps: ConnectDeps = {}): Promise<number> {
  const env = deps.env ?? {};
  const fs = deps.fs ?? new RealFs();
  const localRunner = deps.localRunner ?? new LocalRunner(env);
  const now = deps.now ?? (() => new Date());
  const caps = deps.caps ?? processCapabilities(args, env);

  const parsed = parseArgs(args);
  if (parsed.help) {
    return emitHelp(args, "connect", HELP, caps);
  }
  // --trust-host-key is in USAGE and parseArgs, so the flag check must know it.
  const badFlag = flagFailure("foxden connect", args, caps, {
    boolean: ["--trust-host-key", "--where", "--verbose"],
    valued: ["--identity", "--jump", "--name"],
  });
  if (badFlag !== null) return badFlag;
  if (parsed.error) {
    // `--json` promises stdout always carries one; this exited 2 with zero
    // bytes (audit 15 §C1).
    return failJson(parsed.json, `foxden connect: ${parsed.error}\n${USAGE}`, { caps });
  }
  // `main` leaves `--host` in a local-only command's argv and this one silently
  // took it. The box to connect to is the word, never the flag.
  if (parsed.hostFlag !== undefined) {
    const shown = truncateArg(parsed.hostFlag);
    return failJson(
      parsed.json,
      "foxden connect: --host operates a remote box for one command; the box to connect to is the word after `connect`.\n" +
        `  → foxden connect ${shown || "user@host"}   point at it, and stay there`, { caps },
    );
  }

  if (parsed.name !== undefined && !isBoxName(parsed.name)) {
    return failJson(
      parsed.json,
      `foxden connect: --name "${truncateArg(parsed.name)}" is not a box name (letters, digits, dot, dash, underscore; one word).`,
      { extra: { connected: false }, caps },
    );
  }

  // `--where` reaches no network: the only way to SEE the target
  // `withSavedConnection` injects into every other command (audit 05; 13-F5).
  if (parsed.where) return await reportWhere(fs, env, caps, parsed.json, now());

  // Same reading as the prompt's answer: a flag is no likelier to be a path.
  if (parsed.identity !== undefined) {
    const checked = await checkIdentity(parsed.identity, fs, env);
    if (!checked.ok) {
      return failJson(parsed.json, `foxden connect: --identity: ${checked.why}`, { extra: { connected: false }, caps });
    }
    if (checked.path !== undefined) parsed.identity = checked.path;
  }

  // `~/.ssh/config` is where an operator writes a VPS down.
  const known = likelyServers(await readSshHosts(fs, env));

  let host = parsed.host === undefined ? undefined : normalizeSpec(parsed.host);
  let identity = parsed.identity;
  if (host === undefined) {
    if (!caps.interactive) {
      // Composed, not line by line, so the whole refusal is one document (15 §C1).
      const saved = await readConnection(fs, env, caps);
      return failJson(
        parsed.json,
        "foxden connect: which box? Pass it as [user@]host[:port], e.g. `foxden connect deploy@203.0.113.7`." +
          (saved ? `\n  Right now foxden is pointed at ${saved.host}, saved ${savedAge(saved.connectedAt, now()).words}.` : "") +
          "\n  → foxden connect --where   the saved box, and nothing else",
        { extra: { connected: false }, caps },
      );
    }
    // The saved box is the natural default; then every box this machine knows.
    const previous = await readConnection(fs, env, caps);
    const discover = deps.discover ?? (() => discoverBoxes({ fs, env, runner: localRunner, offline: isOffline(args, env) }));
    const picked = await pickBox(await discover(), previous, { ...deps, offerRent: true });
    if (typeof picked === "symbol") return cancelledExit(caps);
    if (picked === RENT_ONE) {
      // No server yet: rent one. `cloud` waits for it, trusts it by the key it made, and saves it as the box.
      const rent =
        deps.rent ??
        (async (c: Capabilities, e: Record<string, string | undefined>, a: string[], next: "init" | "say") =>
          (await import("./cloud.ts")).rentForConnect({ caps: c, env: e, args: a, next }));
      const carried = [
        ...args.filter((a) => a === "--offline" || a === "--no-anim"),
        ...(deps.forInit?.products ? ["--products", deps.forInit.products] : []),
      ];
      return rent(caps, env, carried, deps.forInit ? "init" : "say");
    }
    if (picked !== null) {
      host = picked.spec;
      // An alias carries its own User/Port/IdentityFile: ssh reads them; a
      // history row carries the `-i` it was typed with.
      identity = picked.identity;
      if (parsed.name === undefined && picked.name !== undefined) parsed.name = picked.name;
    } else {
      const ask = deps.prompt ?? defaultPrompt;
      const answer = await ask("Which server? Its address, e.g. deploy@203.0.113.7", previous?.host);
      if (typeof answer === "symbol" || !answer.trim()) return cancelledExit(caps);
      host = normalizeSpec(answer);
      // Asked until it is an existing path, or blank. This used to take
      // anything: a pasted key blob was saved as `identity` and handed to
      // `ssh -i`, which wants a filename: and the agent hid the mistake.
      for (let attempt = 0; ; attempt++) {
        const key = await ask("Identity file to use: a path, e.g. ~/.ssh/id_ed25519 (blank for the usual one)", previous?.identity ?? "");
        if (typeof key === "symbol") return cancelledExit(caps);
        const checked = await checkIdentity(key, fs, env);
        if (checked.ok) {
          identity = checked.path;
          break;
        }
        // The last attempt refuses on both channels (audit 15 §C1); earlier
        // ones print the reason and re-ask.
        if (attempt >= 2 || !caps.interactive) {
          return failJson(
            parsed.json,
            `foxden connect: ${checked.why}\n  leave it blank to use your default key or the agent.`,
            { extra: { connected: false }, caps },
          );
        }
        note(`foxden connect: ${checked.why}`, undefined, caps);
      }
    }
  }

  let probe: Probe | null = null;
  let trust = parsed.trustHostKey;
  const terminal = deps.terminal ?? { caps, allowMotion: motion(caps, args, env) };
  // Two attempts at most; the second only after the fingerprint was accepted.
  for (let attempt = 0; attempt < 2 && probe === null; attempt++) {
    // One ladder per attempt. Mute off the live tier: a pipe got twelve rung
    // lines before the one it reads; the `--json` document is untouched.
    const rungs = ladderIsLive(terminal.caps, terminal) ? ladder(terminal.caps, CONNECT_STEPS, terminal) : muteLadder;
    try {
      probe = await probeHost(host, identity, localRunner, env, caps.platform, trust, parsed.jump, rungs);
    } catch (err) {
      // A throw inside a rung leaves the block half-drawn; this erases it.
      rungs.stop();
      const failure =
        err instanceof ConnectFailure
          ? err.failure
          : ({ kind: "unknown", says: (err as Error).message, next: null } as Failure);
      const stderr = err instanceof ConnectFailure ? err.stderr : "";
      if (parsed.json) {
        note(`foxden connect: ${(err as Error).message}`, undefined, caps);
        // The one failure whose document lacked the fact that resolves it
        // (audit 11 §7): only the prose path printed the fingerprint, so a
        // non-interactive first connect cost two runs. The question is NOT
        // skipped: `--trust-host-key` still answers it.
        const fingerprint =
          failure.kind === "host-key-unknown" ? await fingerprintOf(host, known, localRunner) : undefined;
        emitJson({
          ok: false,
          connected: false,
          host,
          error: failure.says,
          kind: failure.kind,
          ...(fingerprint !== undefined ? { fingerprint } : {}),
          ssh: stderr.trim(),
        });
        return 1;
      }

      say(caps, "", `${paint(caps, "Could not connect to", "warn")} ${paint(caps, host, "heading")}`);
      // ssh's last line as ssh wrote it, sshd `Banner` included; `--json` keeps
      // `ssh` byte-exact (a raw diagnostic a script asked for).
      const said = stripEscapes(stderr).trim().split("\n").filter(Boolean).at(-1);
      // For an unrecognised failure `says` IS ssh's last line, so printing it
      // here showed the raw text unframed then repeated it framed (audit 12-H3).
      if (!(failure.kind === "unknown" && said === failure.says)) note(`  ${failure.says}`, undefined, caps);
      if (said) note(paint(caps, `  (the connection tool said: ${said})`, "dim"), undefined, caps);

      if (failure.kind === "host-key-unknown" && !trust) {
        if (await trustHostKey(host, known, localRunner, caps, deps)) {
          trust = true;
          continue;
        }
        return 1;
      }
      if (failure.kind === "no-permission") {
        await offerKeySetup(fs, localRunner, env, caps, deps);
        return 1;
      }
      if (failure.next) {
        say(caps, "", `  ${failure.next}`);
      }
      return 1;
    }
  }
  if (probe === null) return 1;

  const connection = {
    host,
    ...(identity !== undefined ? { identity } : {}),
    ...(parsed.name !== undefined ? { name: parsed.name } : {}),
    connectedAt: now().toISOString(),
  };
  const saved = await saveBox(fs, env, connection, caps);

  if (parsed.json) {
    emitJson({ connected: true, name: saved.box.name, ...probe });
    return 0;
  }

  const via = describeSshHost(known.find((h) => h.alias === host) ?? { alias: host });
  say(caps, "", `Connected to ${paint(caps, host, "heading")}${via ? paint(caps, ` (${via})`, "dim") : ""}.`);
  note(`  ${paint(caps, "as   ", "dim")}${accessLine(probe)}`, undefined, caps);
  const verbose = args.includes("--verbose");
  // Reference detail, behind --verbose: the OS, the host profile (every field read off that box), where it is saved.
  if (verbose) {
    if (probe.os) note(`  ${paint(caps, "os   ", "dim")}${probe.os}`, undefined, caps);
    if (probe.hostFacts) note(`  ${paint(caps, "host ", "dim")}${stripEscapes(hostProfileLine(probe.hostFacts))}`, undefined, caps);
  }
  say(caps, `  ${paint(caps, "suite", "dim")}${" "}${installedLine(probe.installed)}`, "");
  if (verbose) {
    const others = saved.saved - 1;
    note(
      paint(caps, `  Saved as ${saved.box.name}` + (others > 0 ? ` beside ${others} other box${others === 1 ? "" : "es"}; \`foxden connect use\` switches between them.` : ".") + ` (${saved.path})`, "dim"),
      undefined,
      caps,
    );
  }
  if (probe.os && !/^Linux/.test(probe.os)) {
    note(paint(caps, "  That box is not Linux; foxden installs onto Linux servers only.", "warn"), undefined, caps);
  }
  // The no-sudo warning used to stop at what was wrong, with no `→` line
  // (audit 11 §6). Still saved: `status`/`logs` are legitimate read-only work.
  if (probe.access === "none") {
    const address = parseHost(host)?.destination.split("@").at(-1) ?? host;
    say(caps, "", `  → foxden connect root@${address}   the same box as an account that can install`);
  } else {
    // One next step: install when nothing is there, else look at what is.
    note(probe.installed.length === 0 ? "  → foxden init      install the suite here" : "  → foxden checkup   one verdict on what runs here", undefined, caps);
  }
  return 0;
}



/** `--where`: the box every other command is silently aimed at. Reads the file
 * and nothing else: so it reports what foxden BELIEVES, which is the question. */
async function reportWhere(
  fs: FsPort,
  env: Record<string, string | undefined>,
  caps: Parameters<typeof paint>[0],
  json: boolean,
  now: Date,
): Promise<number> {
  const saved = await readConnection(fs, env, caps);
  if (!saved) {
    if (json) {
      emitJson({ connected: false, name: null, host: null, identity: null, connectedAt: null, ageDays: null, stale: false });
      return 0;
    }
    note("Not pointed at any box: no box is connected; name one with `foxden connect`.", undefined, caps);
    note("  → foxden connect deploy@203.0.113.7   name the box every later command runs on", undefined, caps);
    return 0;
  }

  const age = savedAge(saved.connectedAt, now);
  if (json) {
    emitJson({
      connected: true,
      name: saved.name,
      host: saved.host,
      identity: saved.identity ?? null,
      connectedAt: saved.connectedAt || null,
      ageDays: age.days,
      stale: age.stale,
    });
    return 0;
  }

  say(caps, `Pointed at ${paint(caps, saved.host, "heading")}, saved ${age.words}.`, `  ${paint(caps, "name    ", "dim")} ${saved.name}`);
  if (saved.identity) note(`  ${paint(caps, "identity", "dim")} ${saved.identity}`, undefined, caps);
  note(`  ${paint(caps, "file    ", "dim")} ${connectionPath(env)}`, undefined, caps);
  if (age.stale) {
    note("", undefined, caps);
    note(
      paint(
        caps,
        `  Nothing has reached that box since; every command, including the ones that change it, goes there.`,
        "warn",
      ), undefined, caps,
    );
  }
  // Padded to one column, like every other pair of `→` lines.
  const reconnect = `foxden connect ${saved.host}`;
  const width = Math.max(reconnect.length, "foxden connect forget".length);
  note(`  → ${reconnect.padEnd(width)}   reach it again, and confirm it is still yours`, undefined, caps);
  note(`  → ${"foxden connect forget".padEnd(width)}   forget it; no box is connected until you name one again`, undefined, caps);
  return 0;
}


/** The line the server identifies itself by. One reader for both channels, so
 * agent and person compare the same string. `ssh-keyscan` does not read
 * `~/.ssh/config`, so an alias is resolved first. */
async function fingerprintOf(
  host: string,
  known: readonly SshConfigHost[],
  localRunner: CommandRunner,
): Promise<string | null> {
  const entry = known.find((h) => h.alias === host);
  const parsed = parseHost(host);
  const hostName = entry?.hostName ?? parsed?.destination.split("@").at(-1) ?? host;
  const port = entry?.port ?? parsed?.port;
  return await hostFingerprint(localRunner, hostName, port).catch(() => null);
}

/** "Is this your server?": the one question that cannot be skipped: saying yes
 * to the wrong one hands the connection to whoever answered. */
async function trustHostKey(
  host: string,
  known: readonly SshConfigHost[],
  localRunner: CommandRunner,
  caps: { interactive: boolean } & Parameters<typeof paint>[0],
  deps: ConnectDeps,
): Promise<boolean> {
  const fingerprint = await fingerprintOf(host, known, localRunner);
  if (fingerprint === null) {
    say(caps, "", "  The server did not answer when asked to identify itself, so there is nothing to check.");
    note("  Whoever runs it can confirm the address is right and that it is switched on.", undefined, caps);
    return false;
  }

  say(caps, "", `  That server identifies itself as ${paint(caps, fingerprint, "accent")}`);
  note(paint(caps, "  Whoever set the server up can read you the same line. They must match.", "dim"), undefined, caps);

  if (!caps.interactive) {
    say(caps, "", "  Once you have checked that line, say so and connect again.", `  → foxden connect ${host} --trust-host-key`);
    return false;
  }
  const ask = deps.confirm ?? defaultConfirm;
  const answer = await ask("Does that match what you were told?");
  if (typeof answer === "symbol" || !answer) {
    say(caps, "", "  Nothing was trusted and nothing was saved. Check the line with whoever runs the server.");
    return false;
  }
  return true;
}

/** The server refused this machine: usually nobody has authorised this person
 * yet. Print the one line they need to send. */
async function offerKeySetup(
  fs: FsPort,
  localRunner: CommandRunner,
  env: Record<string, string | undefined>,
  caps: { interactive: boolean } & Parameters<typeof paint>[0],
  deps: ConnectDeps,
): Promise<void> {
  let keys = await localPublicKeys(fs, env);

  if (keys.length === 0) {
    say(caps, "", "  This machine has no identity file yet (the thing a server checks instead of a password).");
    if (!caps.interactive) {
      note("  → foxden connect   on a terminal; it will offer to make one for you", undefined, caps);
      return;
    }
    const ask = deps.confirm ?? defaultConfirm;
    const answer = await ask("Make one now? (takes a second, and asks you nothing)");
    if (typeof answer === "symbol" || !answer) return;
    try {
      const created = await createKey(localRunner, env, `foxden ${env.USER ?? "operator"}`);
      note(`  Made one: ${created.path}`, undefined, caps);
      keys = [created.publicPath];
    } catch (err) {
      note(`  Could not make one: ${(err as Error).message}`, undefined, caps);
      return;
    }
  }

  const publicKey = await fs.readFile(keys[0]!).then((t) => t.trim(), () => "");
  say(caps, "", "  Send this one line to whoever set the server up, and ask them to give this machine access:", "");
  if (publicKey) note(`    ${publicKey}`, undefined, caps);
  say(caps, "", paint(caps, "  It is safe to paste in a chat or an email: it is the public half, not a password.", "dim"));
  note("  → foxden connect   once they have done that", undefined, caps);
}

function defaultConfirm(message: string): Promise<boolean | symbol> {
  return clackAsk.confirm({ message, initialValue: false });
}

/** The `value` that means "none of these: let me type one". */
const TYPE_ONE = "\u0000type";
/** The `value`, and the answer, that means "I have no server: rent one". */
export const RENT_ONE = "\u0000rent";

/** Which box, asked as a list when there is one to show. Returns the chosen
 * candidate, `null` to type one, `RENT_ONE` to rent one, or clack's cancel.
 * With `offerRent` the list is shown even with nothing known: renting is the
 * one answer a person with no server has, and they are who sees no rows:
 * so then it is the first row. */
export async function pickBox(
  known: readonly BoxCandidate[],
  previous: { host: string; identity?: string } | null,
  deps: ConnectDeps & { offerRent?: boolean },
): Promise<BoxCandidate | null | symbol | typeof RENT_ONE> {
  const rows: BoxCandidate[] = [];
  if (previous) {
    // The saved box stands for its machine, so the row that discovery found for
    // the same one is not offered twice.
    const same = known.find((c) => c.spec === previous.host);
    rows.push({
      ...(same ?? { address: previous.host.toLowerCase() }),
      spec: previous.host,
      where: "the box you were connected to",
      ...(previous.identity !== undefined ? { identity: previous.identity } : {}),
    });
  }
  const seen = new Set(rows.map((r) => r.address));
  for (const candidate of known) {
    if (seen.has(candidate.address)) continue;
    seen.add(candidate.address);
    rows.push(candidate);
  }
  if (!deps.offerRent && (rows.length === 0 || (rows.length === 1 && previous && known.length === 0))) return null;
  const options: Choice[] = rows.map((r) => ({
    value: r.spec,
    label: r.name && r.name !== r.spec ? `${r.name}  ${r.spec}` : r.spec,
    hint: r.where,
    // The box this machine was last connected to is the likeliest one again.
    ...(previous && r.spec === previous.host ? { recommended: true } : {}),
  }));
  const typeOne = { value: TYPE_ONE, label: "another box…", hint: "type [user@]host[:port]" };
  const rent = { value: RENT_ONE, label: "rent a new server…", hint: `no server yet? in your own cloud account: ${releaseCloudNames()}` };
  // Nothing known on this machine: renting is the likelier answer, so it comes first and holds the cursor.
  if (deps.offerRent && rows.length === 0) options.push({ ...rent, recommended: true }, { ...typeOne, label: "a server I already have…" });
  else {
    options.push(typeOne);
    if (deps.offerRent) options.push(rent);
  }

  const choose = deps.choose ?? defaultChoose;
  const answer = await choose({ message: "Which box?", options });
  if (typeof answer === "symbol") return answer;
  if (answer === RENT_ONE) return RENT_ONE;
  return answer === TYPE_ONE ? null : (rows.find((r) => r.spec === answer) ?? null);
}

function defaultChoose(opts: { message: string; options: ReadonlyArray<Choice> }): Promise<string | symbol> {
  // Fifty hosts scroll inside the picker instead of pushing the screen away.
  return clackAsk.select({ ...opts, maxItems: 12 });
}

/** An answer to "which identity file?": a path, nothing, or a reason. */
type IdentityCheck = { ok: true; path: string | undefined } | { ok: false; why: string };

/** Reads an identity answer the way `ssh -i` will: as a filename. Blank is fine.
 * `~` is expanded here: foxden spawns ssh through an argv, so no shell will.
 * Pasted key MATERIAL is named as such, since that is what people paste. */
export async function checkIdentity(
  answer: string,
  fs: FsPort,
  env: Record<string, string | undefined>,
): Promise<IdentityCheck> {
  const value = answer.trim();
  if (!value) return { ok: true, path: undefined };

  if (/^(ssh-|ecdsa-|sk-ssh-|sk-ecdsa-)/.test(value) || value.startsWith("-----BEGIN")) {
    return { ok: false, why: "that is the key's contents, not a path; give the file it lives in (e.g. ~/.ssh/id_ed25519)." };
  }
  if (/\s/.test(value)) {
    return { ok: false, why: `"${value.slice(0, 40)}…" is not a path; an identity file is one filename, no spaces.` };
  }

  const home = homeDir(env) ?? "";
  const path = value === "~" ? home : value.startsWith("~/") && home ? `${home}${value.slice(1)}` : value;

  if (!(await fs.exists(path))) {
    return { ok: false, why: `no file at ${path}.` };
  }
  if (path.endsWith(".pub")) {
    const priv = path.slice(0, -4);
    return {
      ok: false,
      why:
        `${path} is the PUBLIC half; ssh signs with the private one.` +
        ((await fs.exists(priv)) ? ` Try ${priv}.` : ""),
    };
  }
  return { ok: true, path };
}

async function defaultPrompt(message: string, initial?: string): Promise<string | symbol> {
  const answer = await clackAsk.text({ message, ...(initial ? { initialValue: initial } : {}) });
  if (cancelled(answer)) return answer;
  return typeof answer === "string" ? answer : "";
}
