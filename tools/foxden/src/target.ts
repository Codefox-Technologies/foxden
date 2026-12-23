/** Which box a command operates: this one, or one reached over SSH.
 *   foxden status                            # this box
 *   foxden --host deploy@203.0.113.7 status   # that box, from your laptop
 * A target is the trio every command takes as injectable deps: runner, fs, fetch, resolved once from argv.
 * `--host` swaps in `SshRunner`, `SshFs` and a curl-backed fetch, and is stripped from the args the command parses;
 * nothing below this file knows the difference (PRD D5). The two stdio-inheriting paths (`logs --follow`, `backup`
 * scripts) cannot go through the runner: `inheritArgv` gives them the argv to spawn, plain locally, `ssh -t …` remotely. */
import { LocalRunner } from "./adapters/local-runner.ts";
import { currentElevation, ElevatingFs, ElevatingRunner } from "./elevate.ts";
import { fetchVia } from "./adapters/remote-fetch.ts";
import { SshFs } from "./adapters/ssh-fs.ts";
import { muxHost, parseHost, SshRunner, type SshHost } from "./adapters/ssh-runner.ts";
import { RealFs, type FsPort } from "./ports/fs.ts";
import type { CommandRunner } from "./ports/runner.ts";
import type { Capabilities, Env } from "./term/capabilities.ts";
import { failJson } from "./term/json.ts";

export interface Target {
  /** `user@host[:port]` as given, or null for this box. */
  host: string | null;
  runner: CommandRunner;
  fs: FsPort;
  fetchImpl: typeof fetch;
  /** The argv to spawn with inherited stdio for `argv` on this target. */
  inheritArgv(argv: readonly string[], env?: Record<string, string>): Promise<string[]>;
  /** `args` with `--host`/`--identity`/`--jump` removed. */
  rest: string[];
}

export interface SplitTarget {
  host?: string;
  identity?: string;
  /** The server it is reached through (ssh's `-J`), from a saved connection or `--jump`. */
  jump?: string;
  /** Every `--host` value, in order: `resolveTarget` refuses more than one. A repeat used to take the last silently,
   * so an alias expanding to `--host a` plus a typed `--host b` operated `b`. */
  hosts: string[];
  rest: string[];
}

export function splitTarget(args: readonly string[]): SplitTarget {
  const rest: string[] = [];
  const hosts: string[] = [];
  let identity: string | undefined;
  let jump: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--host") {
      const value = args[++i];
      if (value !== undefined) hosts.push(value);
    } else if (arg.startsWith("--host=")) hosts.push(arg.slice("--host=".length));
    else if (arg === "--identity") identity = args[++i];
    else if (arg.startsWith("--identity=")) identity = arg.slice("--identity=".length);
    else if (arg === "--jump") jump = args[++i];
    else rest.push(arg);
  }
  const out: SplitTarget = { hosts, rest };
  const host = hosts[hosts.length - 1];
  if (host !== undefined) out.host = host;
  if (identity !== undefined) out.identity = identity;
  if (jump !== undefined) out.jump = jump;
  return out;
}

const NAMES_SERVER: ReadonlySet<string> = new Set(["--host", "--identity", "--jump"]);

/** The words of `args` that say which server, for a command that runs another one there. */
export function serverWords(args: readonly string[]): string[] {
  return args.filter((arg, i) => NAMES_SERVER.has(arg) || NAMES_SERVER.has(args[i - 1] ?? ""));
}

export function localTarget(rest: string[], env: Env): Target {
  // A person who is not root: the commands and files that need root are run through sudo, asked for in-line.
  const elevation = currentElevation();
  const plain = new LocalRunner(env);
  const runner = elevation === null ? plain : new ElevatingRunner(plain, elevation);
  return {
    host: null,
    runner,
    fs: runner instanceof ElevatingRunner ? new ElevatingFs(new RealFs(), elevation!, runner) : new RealFs(),
    fetchImpl: fetch,
    inheritArgv: async (argv, childEnv) => (runner instanceof ElevatingRunner ? runner.inheritArgv(argv, childEnv) : [...argv]),
    rest,
  };
}

function remoteTarget(spec: string, host: SshHost, rest: string[], env: Env, platform: string): Target {
  // Every command in one foxden run: and the next run within the minute, shares one authenticated connection (`muxHost`).
  const runner = new SshRunner(muxHost(host, env, platform), new LocalRunner(env));
  return {
    host: spec,
    runner,
    fs: new SshFs(runner),
    fetchImpl: fetchVia(runner),
    inheritArgv: (argv, env) => runner.inheritArgv(argv, env),
    rest,
  };
}

/** Resolves `--host`, or throws naming what was wrong with it. `env` and `platform` are the command's (plan §10b):
 * the local runner's children inherit the one, ssh multiplexing is decided by the other. */
export function resolveTarget(args: readonly string[], env: Env, platform: string): Target {
  const { host, hosts, identity, jump, rest } = splitTarget(args);
  if (hosts.length > 1) {
    throw new Error(
      `foxden: --host was given ${hosts.length} times (${hosts.map((h) => `"${h}"`).join(", ")}); a command operates one server.\n` +
        "  → name the server once: `foxden --host user@host <command>`.",
    );
  }
  if (host === undefined) {
    if (identity !== undefined) throw new Error("foxden: --identity only means something with --host");
    return localTarget(rest, env);
  }
  const parsed = parseHost(host);
  if (!parsed) {
    throw new Error(`foxden: --host "${host}" is not [user@]host[:port] (e.g. deploy@203.0.113.7 or root@vps.example.com:2222)`);
  }
  if (identity !== undefined) parsed.identity = identity;
  if (jump !== undefined) parsed.proxyJump = jump;
  return remoteTarget(host, parsed, rest, env, platform);
}

/** `resolveTarget` with the refusal printed instead of thrown: through the one refusal helper, so a bad `--host` gets
 * the card on a terminal and the standard document under `--json`. */
export function targetOrRefuse(args: readonly string[], caps: Capabilities, env: Env): Target | null {
  try {
    return resolveTarget(args, env, caps.platform);
  } catch (err) {
    failJson(args.includes("--json"), (err as Error).message, { caps });
    return null;
  }
}
