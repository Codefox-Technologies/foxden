/**
 * The D5 remote-host seam: a `CommandRunner` running each argv on another box
 * over `ssh`. The ONE place an argv array becomes a shell string (ssh's wire
 * protocol); `shellQuote` single-quotes every element so nothing is re-parsed
 * on the far side. Nothing else may build a command string.
 * Root: the apps on a server belong to it. Somebody who is not root gets
 * `sudo -n` once a probe shows passwordless sudo; without it each command runs
 * as them, and one refused for want of root stops the run with the way out.
 * foxden never types a sudo password over ssh.
 * SECURITY: `env` never travels in the command string, `env K=V …` put the
 * updater's secret and HMAC into `ps` and sudo's `/var/log/auth.log`
 * (2026-09-04 audit, 05-safety-secrets §3 / 17-red-team F2 / 13-hostile-sre F1).
 * Assignments travel on stdin ahead of the caller's own: `remoteCommand` wraps
 * argv in `ENV_STDIN_PROGRAM`, which reads exactly N `K=V` lines, exports and
 * execs. So `remoteCommand` and `remoteStdin` are a PAIR: a command from the
 * first blocks forever on `read` without the second; `raw()` pairs them.
 * `remoteCommandInlineEnv` is the exception, for `inheritArgv` (stdin is the
 * operator's terminal, no pipe to frame on): it keeps `env K=V` and REFUSES a
 * secret-shaped name. `cwd` travels as `cd -- dir &&`; BatchMode fails fast on
 * a missing key or unknown host rather than hanging on an unseen prompt.
 */
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { configHome } from "../auth/credentials.ts";
import { deniedForRoot, ElevationRefused } from "../elevate.ts";
import { RunnerError } from "../ports/runner.ts";
import { sleep } from "../term/sleep.ts";
import type { CommandRunner, RunOptions, RunResult } from "../ports/runner.ts";

export interface SshHost {
  destination: string;
  port?: number;
  identity?: string;
  /** `StrictHostKeyChecking=accept-new`. Only set after a person saw the
   * fingerprint and confirmed it (`ssh-onboard.ts`). */
  acceptNewHostKey?: boolean;
  /** `ControlPath`: shared-connection socket; set by `muxHost`. */
  controlPath?: string;
  /** `-J user@bastion[,…]`: jump chain from ssh_config or `connect --jump`. */
  proxyJump?: string;
}

/** Where shared sockets live; null costs sharing only. `$XDG_RUNTIME_DIR` first
 * (per-boot state): config-home-only put dead sockets into dotfiles repos
 * (2026-09-04 audit, 20.F12); config home is the fallback (macOS, bare `su`). */
export function muxDir(env: Record<string, string | undefined>): string | null {
  if (env.XDG_RUNTIME_DIR) return `${env.XDG_RUNTIME_DIR}/foxden/cm`;
  const base = configHome(env);
  return base === null ? null : `${base}/foxden/cm`;
}

/** Unix socket paths cap at 104 bytes (macOS; 108 Linux) and ssh appends ~17
 * while binding; over that it refuses outright ("ControlPath too long", 255).
 * Checked first, so a deep home loses sharing, not its box. */
const MAX_SOCKET_PATH = 84;

/** `host` with connection sharing on; `FOXDEN_SSH_MUX=0` opts out. The socket
 * is named for destination, port AND identity: two boxes, or one box on two
 * keys, must never share one. Windows, no home, or too long a path: no sharing,
 * silently, still connecting the ordinary way. */
export function muxHost(
  host: SshHost,
  // From the caller (plan §10b), so tests pin socket path and Windows opt-out.
  env: Record<string, string | undefined>,
  platform: string,
): SshHost {
  if (env.FOXDEN_SSH_MUX === "0" || platform === "win32") return host;
  const dir = muxDir(env);
  if (dir === null) return host;
  const name = createHash("sha1")
    // The way there is part of who it is: the same private address behind two bastions is two servers.
    .update(`${host.destination}\u0000${host.port ?? ""}\u0000${host.identity ?? ""}\u0000${host.proxyJump ?? ""}`)
    .digest("hex")
    .slice(0, 12);
  const controlPath = `${dir}/${name}`;
  if (controlPath.length > MAX_SOCKET_PATH) return host;
  return { ...host, controlPath };
}

/** Legal destination characters; anything else is refused before it reaches an
 * argv: notably a leading `-`, which ssh reads as an option. Colons allowed
 * for IPv6 literals. */
const DESTINATION = /^[A-Za-z0-9][A-Za-z0-9._:-]*(@[A-Za-z0-9][A-Za-z0-9._:-]*)?$/;

/** A bare colon-carrying host part must be all hex groups and colons to count
 * as an IPv6 literal. */
const IPV6_LITERAL = /^[0-9A-Fa-f:]+$/;

/** Inside `[…]`: an IPv6 literal with optional scope id, or a host name. A
 * loose `[^\]]+` was a bypass: `[-oProxyCommand=id]` reached ssh as an option
 * (SB1.6). */
const BRACKETED = /^(?:[0-9A-Fa-f:]+(?:%[A-Za-z0-9._-]+)?|[A-Za-z0-9][A-Za-z0-9._-]*)$/;

/** Parses `[user@]host[:port]`, plus the bracketed IPv6 form, the only
 * unambiguous way to give a colon-bearing address a port. */
export function parseHost(spec: string): SshHost | null {
  const bracket = spec.match(/^(?:([A-Za-z0-9][A-Za-z0-9._-]*)@)?\[([^\]]+)\](?::(\d{1,5}))?$/);
  if (bracket) {
    const user = bracket[1];
    const addr = bracket[2]!;
    const port = bracket[3] !== undefined ? Number(bracket[3]) : undefined;
    if (!BRACKETED.test(addr)) return null;
    if (port !== undefined && (port < 1 || port > 65535)) return null;
    const destination = user ? `${user}@${addr}` : addr;
    return port === undefined ? { destination } : { destination, port };
  }
  // A bare IPv6 literal takes no `:port` (ssh's rule), and the test must run on
  // the HOST part: gating on `!spec.includes("@")` rewrote `deploy@2001:db8::1`
  // to a different box (2026-09-04 audit F10).
  const at = spec.indexOf("@");
  const hostPart = at === -1 ? spec : spec.slice(at + 1);
  if ((hostPart.match(/:/g) ?? []).length >= 2) {
    // Refuse rather than pick a reading: `bad::spec` reached ssh and burned
    // ConnectTimeout on a name nobody meant (2026-09-04 audit, 9.6). Scoped or
    // ported addresses use the bracket form.
    if (!IPV6_LITERAL.test(hostPart)) return null;
    if (!DESTINATION.test(spec)) return null;
    return { destination: spec };
  }
  const m = spec.match(/^(.*?)(?::(\d{1,5}))?$/);
  if (!m) return null;
  const destination = m[1]!;
  const port = m[2] !== undefined ? Number(m[2]) : undefined;
  if (!DESTINATION.test(destination)) return null;
  if (port !== undefined && (port < 1 || port > 65535)) return null;
  return port === undefined ? { destination } : { destination, port };
}

export function shellQuote(word: string): string {
  if (/^[A-Za-z0-9_./:=@%+,-]+$/.test(word)) return word;
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

export function shellJoin(argv: readonly string[]): string {
  return argv.map(shellQuote).join(" ");
}

export function sshArgv(host: SshHost, remoteCommand: string, tty = false): string[] {
  // ConnectTimeout: a box that never answers. ServerAlive: one that answered
  // then stalled: an idle TCP session never errors, so this used to hang
  // forever. 4×15 s = a minute (SB1.7).
  const argv = [
    "ssh",
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=4",
  ];
  if (host.acceptNewHostKey) argv.push("-o", "StrictHostKeyChecking=accept-new");
  if (host.controlPath !== undefined) {
    // ControlPersist keeps the master alive for the next foxden command. The
    // path must go as `-S <path>`: `-o ControlPath=…` is re-parsed by ssh's
    // option reader, so a runtime dir with a space broke it (SB1.7).
    argv.push("-o", "ControlMaster=auto", "-S", host.controlPath, "-o", "ControlPersist=60");
  }
  if (tty) argv.push("-t");
  if (host.port !== undefined) argv.push("-p", String(host.port));
  if (host.identity !== undefined) argv.push("-i", host.identity);
  // -J as its own argv element, so a value with a `,` is never re-parsed.
  if (host.proxyJump !== undefined && host.proxyJump !== "") argv.push("-J", host.proxyJump);
  argv.push("--", host.destination, remoteCommand);
  return argv;
}

/** Constant `sh -c` program taking the environment on stdin: `$1` = how many
 * `K=V` lines, the rest of the positionals = the real argv. POSIX `read` on a
 * pipe consumes byte by byte, so after N lines stdin sits exactly at the
 * caller's own body (`deliverViaExec` relies on it). `export "$kv"` is one word
 * expansion, not an eval: `x; rm -rf /` is exported literally. */
export const ENV_STDIN_PROGRAM =
  'n=$1; shift; while [ "$n" -gt 0 ]; do IFS= read -r kv || exit 1; export "$kv"; n=$((n - 1)); done; exec "$@"';

/** Names whose VALUE must never reach an argv; refuses the inline-env path
 * only (the stdin path carries everything safely). */
const SECRET_ENV_NAME = /SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|SIGNATURE|_SIG$|APIKEY|API_KEY|_KEY$/i;

/** Framing is line-based: a non-identifier name or a value with a newline/NUL
 * is refused, rather than truncating the preamble and leaking the remainder
 * into the command's own stdin. */
function checkEnv(env: Record<string, string>): void {
  for (const [k, v] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
      throw new Error(`foxden ssh: ${JSON.stringify(k)} is not a usable environment variable name.`);
    }
    if (/[\n\0]/.test(v)) {
      throw new Error(`foxden ssh: the value of ${k} contains a newline or NUL, which cannot cross the ssh env frame.`);
    }
  }
}

function hasEnv(env?: Record<string, string>): env is Record<string, string> {
  return env !== undefined && Object.keys(env).length > 0;
}

/** cwd and sudo folded into a command string, env moved OFF the command line
 * onto stdin (file header). MUST be paired with `remoteStdin` on the same
 * options: the command reads its environment off the pipe before running. */
export function remoteCommand(
  argv: readonly string[],
  opts: { env?: Record<string, string>; cwd?: string; sudo: boolean },
): string {
  let words: string[] = [...argv];
  if (hasEnv(opts.env)) {
    checkEnv(opts.env);
    words = ["sh", "-c", ENV_STDIN_PROGRAM, "sh", String(Object.keys(opts.env).length), ...words];
  }
  if (opts.sudo) words = ["sudo", "-n", "--", ...words];
  const command = shellJoin(words);
  return opts.cwd !== undefined ? `cd -- ${shellQuote(opts.cwd)} && ${command}` : command;
}

/** The stdin `remoteCommand` expects: env preamble, then the caller's own. */
export function remoteStdin(
  opts: { env?: Record<string, string>; stdin?: string },
): string | undefined {
  if (!hasEnv(opts.env)) return opts.stdin;
  checkEnv(opts.env);
  const preamble = Object.entries(opts.env)
    .map(([k, v]) => `${k}=${v}\n`)
    .join("");
  return preamble + (opts.stdin ?? "");
}

/** `env K=V …` in the command, for the ONE caller whose stdin is the operator's
 * terminal (`inheritArgv`). A secret-shaped name is refused rather than written
 * to the far side's process table and sudo log. */
export function remoteCommandInlineEnv(
  argv: readonly string[],
  opts: { env?: Record<string, string>; sudo: boolean },
): string {
  let words: string[] = [...argv];
  if (hasEnv(opts.env)) {
    checkEnv(opts.env);
    for (const k of Object.keys(opts.env)) {
      if (SECRET_ENV_NAME.test(k)) {
        throw new Error(
          `foxden ssh: refusing to put ${k} on the remote command line; ` +
            "an inherited-stdio command has no stdin to carry it (see ssh-runner.ts).",
        );
      }
    }
    words = ["env", ...Object.entries(opts.env).map(([k, v]) => `${k}=${v}`), ...words];
  }
  if (opts.sudo) words = ["sudo", "-n", "--", ...words];
  return shellJoin(words);
}

/** Shapes the ssh CLIENT prints when it fails on its own, line-anchored.
 * UNVERIFIED by construction (nothing here talks to a box); a missing shape
 * falls back to an ordinary non-zero result, never a wrong classification. */
const SSH_TRANSPORT_STDERR: readonly RegExp[] = [
  /^ssh: /,
  /^ssh_exchange_identification: /,
  /^kex_exchange_identification: /,
  /^banner exchange: /,
  /^Permission denied \(/,
  /^Host key verification failed\./,
  /^Connection (?:closed|reset|timed out) /,
  /^Timeout, server .* not responding/,
  /^No route to host/,
  /^ControlPath too long/,
  /^Bad configuration option/,
];

/** ssh's own failure in its own words, else null. Exit 255 alone is NOT the
 * test: it is legal for a remote command, and misreading one hides a real
 * failure (2026-09-04 audit 9.6). All three must hold: 255, empty stdout, and
 * a stderr line matching a shape above. */
export function sshTransportFailure(res: RunResult): string | null {
  if (res.code !== 255 || res.stdout !== "") return null;
  // ssh's own last line for this is the one it gives for a server it never met.
  if (res.stderr.includes("REMOTE HOST IDENTIFICATION HAS CHANGED")) return "its fingerprint is not the one this computer met there before";
  for (const line of res.stderr.split("\n")) {
    const text = line.trim();
    if (SSH_TRANSPORT_STDERR.some((shape) => shape.test(text))) return text;
  }
  return null;
}

/** How commands run remotely: uid 0, passwordless sudo, or no route to root. */
export type Access = "root" | "sudo" | "none";

/** Sessions one runner keeps open at once. sshd's `MaxSessions` defaults to 10
 * per connection and every run shares one multiplexed connection, so `doctor`'s
 * fan-out (five products × a dozen reads) had sshd refuse the surplus; ssh fell
 * back to fresh connections, `MaxStartups` dropped some, and each dropped read
 * came back as a missing file or a failed health probe (prod-box, 21 Sep
 * 2026: the fails changed on every run). Two below the default leaves room
 * for a `logs -f` or a second foxden sharing the master. */
export const MAX_SESSIONS = 8;

/** The master refused a channel: not the box saying no. Retried, never shown. */
const MUX_REFUSED = /mux_client_request_session: session request failed|Session open refused by peer/;
const MUX_RETRIES = 3;

export class SshRunner implements CommandRunner {
  private accessProbe: Promise<Access> | null = null;
  private muxReady: Promise<void> | null = null;
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    readonly host: SshHost,
    private readonly local: CommandRunner,
  ) {}

  /** Runs WITHOUT the sudo decision: the probe itself, and callers that must
   * see the connecting user as-is. */
  private async raw(
    argv: readonly string[],
    opts: RunOptions = {},
    sudo = false,
    /** Whether ssh's OWN failure throws; false only for `runUnprivileged`. */
    classify = true,
  ): Promise<RunResult> {
    await this.ensureMuxDir();
    const command = remoteCommand(argv, { env: opts.env, cwd: opts.cwd, sudo });
    // The pair: the command reads its env off this stdin before exec.
    const stdin = remoteStdin({ env: opts.env, stdin: opts.stdin });
    const local: RunOptions = {};
    if (stdin !== undefined) local.stdin = stdin;
    if (opts.timeoutMs !== undefined) local.timeoutMs = opts.timeoutMs;
    if (opts.onOutput !== undefined) local.onOutput = opts.onOutput;
    const res = await this.session(() => this.local.run(sshArgv(this.host, command), local));
    // A box never reached has not said "no": returning ssh's 255 as an ordinary
    // result made a dead host look like a missing file (2026-09-04 audit 9.6).
    const why = classify ? sshTransportFailure(res) : null;
    if (why !== null) {
      throw new RunnerError(
        `could not reach ${this.host.destination} over ssh: ${why}`,
        [...argv],
        "unreachable",
        undefined,
        this.host.destination,
      );
    }
    return res;
  }

  /** One ssh invocation inside the `MAX_SESSIONS` cap, re-run when the master
   * refused the channel (another process sharing it can still fill it). */
  private async session(spawn: () => Promise<RunResult>): Promise<RunResult> {
    // A released slot passes straight to the next waiter, so `active` never overshoots.
    if (this.active >= MAX_SESSIONS) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      let res = await spawn();
      for (let i = 1; i <= MUX_RETRIES && res.code === 255 && res.stdout === "" && MUX_REFUSED.test(res.stderr); i++) {
        await sleep(200 * i);
        res = await spawn();
      }
      return res;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  /** ssh fails the whole command if the ControlPath dir is missing. Once per
   * runner, before the first connection. */
  private ensureMuxDir(): Promise<void> {
    if (this.host.controlPath === undefined) return Promise.resolve();
    const dir = this.host.controlPath.slice(0, this.host.controlPath.lastIndexOf("/"));
    this.muxReady ??= mkdir(dir, { recursive: true, mode: 0o700 }).then(
      () => undefined,
      // Unwritable home: drop sharing, connect plain.
      () => void delete this.host.controlPath,
    );
    return this.muxReady;
  }

  /** Once per connection, never cached across processes: uid 0 → root, else
   * sudo only if `sudo -n true` succeeds. An unreachable box raises here and
   * `withRunnerGuard` turns it into ssh's real message. */
  private probeAccess(): Promise<Access> {
    this.accessProbe ??= (async () => {
      const id = await this.raw(["id", "-u"], { timeoutMs: 15_000 });
      if (id.code !== 0) return "none";
      if (id.stdout.trim() === "0") return "root";
      const sudo = await this.raw(["sudo", "-n", "true"], { timeoutMs: 15_000 });
      return sudo.code === 0 ? "sudo" : "none";
    })();
    return this.accessProbe;
  }

  private async needsSudo(): Promise<boolean> {
    return (await this.probeAccess()) === "sudo";
  }

  /** The same probe `run` makes, for a caller that wants to *say* how it will
   * run things (`foxden server add`). */
  accessLevel(): Promise<Access> {
    return this.probeAccess();
  }

  async run(argv: string[], opts: RunOptions = {}): Promise<RunResult> {
    const access = await this.probeAccess();
    const res = await this.raw(argv, opts, access === "sudo");
    if (access === "none" && deniedForRoot(argv, res)) {
      const address = this.host.destination.split("@").at(-1)!;
      const me = this.host.destination.includes("@") ? this.host.destination : `<you>@${address}`;
      throw new ElevationRefused(
        `foxden: the apps on ${address} belong to root, and this account cannot act as root there without a password.\n` +
          `  → foxden server add root@${address}   the same server, as root\n` +
          `  → ssh ${me}   or sign in and run foxden there: on the server it asks for the password`,
      );
    }
    return res;
  }

  /** Runs as the connecting user, never sudo: for a caller that must see who
   * it *is*, not who it can become. Also the one path that does NOT raise on
   * ssh's own failure: `foxden server add` classifies ssh's stderr itself. */
  runUnprivileged(argv: string[], opts: RunOptions = {}): Promise<RunResult> {
    return this.raw(argv, opts, false, false);
  }

  /** The argv a caller spawns with inherited stdio: same sudo decision, a pty
   * so Ctrl-C reaches the far side. stdin is the operator's terminal, so `env`
   * keeps the inline shape and a secret-shaped name is refused. */
  async inheritArgv(argv: readonly string[], env?: Record<string, string>): Promise<string[]> {
    const sudo = await this.needsSudo();
    await this.ensureMuxDir();
    return sshArgv(this.host, remoteCommandInlineEnv(argv, { env, sudo }), true);
  }
}
