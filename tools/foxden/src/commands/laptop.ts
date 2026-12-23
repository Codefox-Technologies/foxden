/** Foxden runs on a Linux server. With no server named, a command would work on the computer foxden runs on: on a Mac or
 * Windows somebody's laptop, which nothing is installed onto.
 * What is judged is the TARGET, not this program's OS: letting every Linux through is fail-open, a workstation, a WSL
 * session and a CI container are all Linux and none is a server to change. A server is one because somebody named it
 * (`--server`, or the saved one folded in), foxden installed something on it (`src/local-box.ts`), or they said this
 * machine is it with `FOXDEN_LOCAL=1`. An injected runner (a test) is the test's server. */
import type { Capabilities, Env } from "../term/capabilities.ts";
import { failJson } from "../term/json.ts";
import type { Target } from "../target.ts";

/** "The server is not ready: the fix is a command you run". */
const NOT_READY_EXIT_CODE = 3;

/** "This machine is the server, work on it". An environment variable, not a flag: a flag would need stripping from argv
 * before each command parses its own. */
export const LOCAL_OPT_IN_VAR = "FOXDEN_LOCAL";

/** Truthy the way `FOXDEN_OFFLINE` is: `1`, `true`, `yes`, `on`. */
export function optedInLocal(env: Env): boolean {
  return ["1", "true", "yes", "on"].includes(env[LOCAL_OPT_IN_VAR]?.toLowerCase() ?? "");
}

/** This machine is the server commands work on. */
export function localIsServer(platform: string, env: Env): boolean {
  return platform === "linux" && optedInLocal(env);
}

/** Set, the way the rest of foxden reads a flag variable. */
function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

/** The environment's half of "this looks like a server": reached over SSH, no desktop session, not CI, not WSL.
 * `src/local-box.ts` adds the container check, which needs the disk. */
export function serverSignals(env: Env): boolean {
  if (!isSet(env.SSH_CONNECTION) && !isSet(env.SSH_CLIENT)) return false;
  if (isSet(env.DISPLAY) || isSet(env.WAYLAND_DISPLAY)) return false;
  if (isSet(env.CI) || isSet(env.GITHUB_ACTIONS) || isSet(env.GITLAB_CI) || isSet(env.BUILDKITE)) return false;
  return !(isSet(env.WSL_DISTRO_NAME) || isSet(env.WSL_INTEROP));
}

/** A person at a terminal has named no server: they are asked which one (`where.ts`) instead of being refused. */
export function needsServer(check: { hasHost: boolean; caps: Capabilities; json: boolean; env: Env }): boolean {
  return !check.hasHost && !check.json && check.caps.interactive && !localIsServer(check.caps.platform, check.env);
}

export interface LaptopCheck {
  /** `foxden status`, `foxden install`: the prefix every message carries. */
  command: string;
  target: Target;
  /** A runner was injected: the server is the test's, never this machine. */
  injectedRunner: boolean;
  caps: Capabilities;
  /** The pre-`caps` spelling, still accepted; it wins over `caps.platform` when both are given. */
  platform?: string;
  json?: boolean;
  /** The run's environment from `main`: the opt-in is read here and nowhere else; absent means no opt-in. */
  env?: Env;
}

/** Null when the command may go on; otherwise the refusal has been printed (and emitted under --json) and the exit code
 * returned. The code is 3, not 2: nothing is wrong with the command, and the message names the fix. */
export function refuseOnLaptop(check: LaptopCheck): number | null {
  const platform = check.platform ?? check.caps.platform;
  const env = check.env ?? {};
  if (check.target.host !== null || check.injectedRunner || localIsServer(platform, env)) return null;
  const linux = platform === "linux";
  const ways: Array<[string, string]> = [
    ["foxden server add user@host", "name the server; every command then works on it"],
    [`${check.command} --server user@host`, "only this once"],
    ["foxden server rent", "no server yet? rent one in your own cloud account"],
  ];
  if (linux) {
    const here: [string, string] = [`${LOCAL_OPT_IN_VAR}=1 ${check.command}`, "this machine is the server"];
    if (serverSignals(env)) ways.unshift(here);
    else ways.push(here);
  }
  const column = Math.max(...ways.map(([cmd]) => cmd.length)) + 3;
  const message =
    `${check.command} works on a server, and ${linux ? "foxden does not know whether this machine is one" : "this computer is not one"}.\n` +
    ways.map(([cmd, tail]) => `  → ${cmd.padEnd(column)}${tail}`).join("\n");
  failJson(check.json === true, message, { code: NOT_READY_EXIT_CODE, caps: check.caps });
  return NOT_READY_EXIT_CODE;
}
