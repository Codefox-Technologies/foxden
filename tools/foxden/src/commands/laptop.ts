/** foxden operates a Linux server. With no box connected, "this box" is the machine foxden runs on: on a Mac or
 * Windows the operator's laptop, which nothing is installed onto. Every operate command used to run anyway, and doctor
 * and init each carried their own copy of the refusal; this is it once.
 * What is judged is the TARGET, not this CLI's OS: letting `platform === "linux"` through is fail-open, a Linux
 * workstation, a WSL session and a CI container are all Linux and none is a box to mutate (audit 20.F3). A box is a
 * box because the operator named one (`--host`, or the saved connection folded in) or said this machine IS the box
 * with `FOXDEN_LOCAL=1`. An injected runner (a test) is the test's box. */
import type { Capabilities, Env } from "../term/capabilities.ts";
import { failJson } from "../term/json.ts";
import type { Target } from "../target.ts";

/** "The box is not ready: the fix is a command you run". */
const NOT_READY_EXIT_CODE = 3;

/** The operator's "this machine is the server, operate it". An environment variable, not a `--local` flag: the flag
 * would need stripping from argv before each command parses its own, and unstripped it reaches twelve commands as
 * `unknown option`. The var also survives `sudo -E`. */
export const LOCAL_OPT_IN_VAR = "FOXDEN_LOCAL";

/** Truthy the way `FOXDEN_OFFLINE` is: `1`, `true`, `yes`, `on`. Exported because the launcher must answer the SAME
 * question: `menu.ts` used `platform === "linux"` alone (the 20.F3 fail-open), so a Linux workstation was told it was
 * the box and then refused by every command. */
export function optedInLocal(env: Record<string, string | undefined>): boolean {
  const value = env[LOCAL_OPT_IN_VAR];
  if (!value) return false;
  const v = value.toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

/** Set, the way the rest of foxden reads a flag variable. */
function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

/** The environment's half of "this looks like a server": reached over SSH, no desktop session, not CI, not WSL.
 * `src/local-box.ts` adds the container check, which needs the disk; a refusal only reorders its advice on this. */
export function serverSignals(env: Record<string, string | undefined>): boolean {
  if (!isSet(env.SSH_CONNECTION) && !isSet(env.SSH_CLIENT)) return false;
  if (isSet(env.DISPLAY) || isSet(env.WAYLAND_DISPLAY)) return false;
  if (isSet(env.CI) || isSet(env.GITHUB_ACTIONS) || isSet(env.GITLAB_CI) || isSet(env.BUILDKITE)) return false;
  return !(isSet(env.WSL_DISTRO_NAME) || isSet(env.WSL_INTEROP));
}

/** The operator's word for a platform, not Node's. */
export function platformName(platform: string): string {
  if (platform === "darwin") return "a Mac";
  if (platform === "win32") return "Windows";
  return platform;
}

export interface LaptopCheck {
  /** `foxden status`, `foxden init`: the prefix every message carries. */
  command: string;
  /** What the command does to a box: "examines", "installs onto", "operates". */
  verb: string;
  target: Target;
  /** A runner was injected: the box is the test's, never this machine. */
  injectedRunner: boolean;
  /** The terminal resolved once: `caps.platform` is judged (plan §10b) and the refusal is drawn for it. */
  caps: Capabilities;
  /** The pre-`caps` spelling, still accepted; it wins over `caps.platform` when both are given. */
  platform?: string;
  json?: boolean;
  /** The run's environment from `main`: the opt-in is read here and nowhere else; absent means no opt-in. */
  env?: Env;
}

/** Null when the command may proceed; otherwise the refusal has been printed (and emitted under --json) and the exit
 * code returned. The code is 3, not 2: nothing is installed and the message names the fix (audit 01). */
export function refuseOnLaptop(check: LaptopCheck): number | null {
  const platform = check.platform ?? check.caps.platform;
  const env = check.env ?? {};
  // A named box: `--host`, or saved by `foxden connect`, is a box.
  if (check.target.host !== null || check.injectedRunner) return null;
  // Only Linux can BE the server, so the opt-in means nothing on Mac or Windows.
  const canBeTheBox = platform === "linux";
  if (canBeTheBox && optedInLocal(env)) return null;
  const bare = check.command.replace(/^foxden /, "");
  // The `→` lines are a two-column block whose second column must line up, within a block and between two gated
  // commands run back to back; a literal two-space pad made `logs` and `status` ragged (audit 12 §N1). The column is
  // the widest command (always the `--host` one) plus a two-space gutter.
  const connect = "foxden connect user@host";
  const oneShot = `foxden --host user@host ${bare}`;
  const optIn = `${LOCAL_OPT_IN_VAR}=1 ${check.command}`;
  const ways: Array<[string, string]> = [
    [connect, `then run this again; it ${check.verb} that box`],
    [oneShot, "the same, for one command"],
    ["foxden cloud", "no server yet? rent one in your own cloud account"],
  ];
  // On Linux, the third way out: foxden running ON the box it operates. Naming it is the whole gentleness of the
  // break: before 20.F3 that operator was let through silently.
  const serverLike = canBeTheBox && serverSignals(env);
  if (serverLike) ways.unshift([optIn, "this looks like the server (SSH, no desktop); run it here"]);
  else if (canBeTheBox) ways.push([optIn, "only if THIS machine is the server"]);
  const column = Math.max(...ways.map(([cmd]) => cmd.length)) + 2;
  const said = canBeTheBox
    ? serverLike
      ? "and no box is named; this machine looks like one, but is only used when you say so"
      : "and no box is named; this machine is not assumed to be one"
    : `and this machine is ${platformName(platform)}`;
  const message =
    `${check.command}: ${check.verb} a Linux server, ${said}.\n` +
    ways.map(([cmd, tail]) => `  → ${cmd.padEnd(column)}${tail}`).join("\n");
  return failJson(check.json === true, message, { code: NOT_READY_EXIT_CODE, caps: check.caps });
}

/** `init` with no box, run by a person: rather than refuse and send them to `connect`, it runs `connect`'s picker
 * itself and installs onto what they pick: one command where there were two. Only on a terminal (a script still
 * gets the refusal, which names the flag it needs), never under `--json`, and only when there is genuinely no box:
 * a named one, or this Linux machine by opt-in, is already an answer. */
export function connectsFirst(check: { hasHost: boolean; caps: Capabilities; json: boolean; env: Env }): boolean {
  if (check.hasHost || check.json || !check.caps.interactive) return false;
  return !(check.caps.platform === "linux" && optedInLocal(check.env));
}

/** Flags that already answer what the opener would ask: someone who typed one knows what they want, and a script
 * must never meet a question. */
const ANSWERED_BY_FLAG = ["--yes", "--agent", "--env-file", "--products", "--host"];

/** Whether bare `foxden`, or `init` with no box, opens by asking what the person wants (src/opener.ts). The one guard:
 * `connectsFirst`'s (a person at a terminal, no box named, not `--json`, this machine not opted in as the box) plus
 * every flag or variable that already answers a question the opener asks. */
export function asksIntent(check: { args: readonly string[]; hasHost: boolean; caps: Capabilities; json: boolean; env: Env }): boolean {
  if (!connectsFirst(check)) return false;
  const given = (flag: string) => check.args.some((a) => a === flag || a.startsWith(`${flag}=`));
  if (check.args.includes("-y") || ANSWERED_BY_FLAG.some(given)) return false;
  return !check.env.FOXDEN_PRODUCTS && !check.env.FOXDEN_AGENT;
}
