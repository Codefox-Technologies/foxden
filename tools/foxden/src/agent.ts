/**
 * Agent mode: `--agent`, or `FOXDEN_AGENT=1` in the environment, for a coding
 * agent or a script driving foxden. It is a bundle of switches that already
 * exist, not a second output format, so everything `--json` promises holds:
 *
 * - **`--json`**: one document on stdout, `ok` to branch on, a refusal's
 *   `error` with its `→` lines as `hints` (the first is the recommended next
 *   command). `logs --follow` is the exception: a followed tail is a stream,
 *   so it stays text; `logs` without it is a document like the rest.
 * - **`--non-interactive`**: nothing waits on a keypress. A question with no
 *   flag is refused, naming the flag.
 * - **`--quiet`**: no progress or receipts on stderr, so an agent's context
 *   holds results, not spinners.
 *
 * It never implies `--yes`. An agent confirms only what its person agreed to,
 * and says so with `--yes` itself; until then the refusal carries
 * `needsConfirmation` and the plan. Bare `foxden --agent` prints `agentGuide()`:
 * every command, where it runs, and the conventions above, as one document.
 *
 * Nothing here reads the process (plan §10b): `main` hands the env in.
 */
import { HUBS } from "./commands/nav.ts";
import type { Env } from "./term/capabilities.ts";
import { GLOBAL_FLAGS } from "./term/usage.ts";

export const AGENT_FLAG = "--agent";

/** The switches agent mode turns on. */
const IMPLIED = ["--json", "--non-interactive", "--quiet"] as const;

/** Whether argv asks for a stream, never a document: `--json` is refused there. */
function streams(command: string | undefined, args: readonly string[]): boolean {
  return command === "logs" && (args.includes("--follow") || args.includes("-f"));
}

/** `--agent` on argv, or `FOXDEN_AGENT` set to anything but empty, `0` or `false`. */
export function agentMode(args: readonly string[], env: Env): boolean {
  if (args.includes(AGENT_FLAG)) return true;
  const value = env.FOXDEN_AGENT?.trim().toLowerCase();
  return value !== undefined && value !== "" && value !== "0" && value !== "false";
}

/** The command word: the first word that is neither a flag nor a valued global flag's value. */
function commandWord(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") return undefined;
    if (GLOBAL_FLAGS.valued.includes(arg)) {
      i++;
      continue;
    }
    if (!arg.startsWith("-")) return arg;
  }
  return undefined;
}

/** `args` with `--agent` replaced by the switches it implies (each once). Unchanged outside agent mode. */
export function withAgent(args: readonly string[], env: Env): string[] {
  if (!agentMode(args, env)) return [...args];
  const out = args.filter((a) => a !== AGENT_FLAG);
  const stream = streams(commandWord(out), out);
  for (const flag of IMPLIED) {
    if (stream && flag === "--json") continue;
    if (!out.includes(flag)) out.push(flag);
  }
  return out;
}

export interface AgentCommand {
  name: string;
  /** The launcher door it sits behind: setup, check, manage or account. */
  door: string;
  /** "box": the connected server (`--host`, `--box`, or `foxden connect`); "this machine": where foxden runs. */
  runsOn: "box" | "this machine";
  summary: string;
  subcommands?: readonly string[];
}

/** The document bare `foxden --agent` prints: enough to drive foxden without reading its prose help. */
export function agentGuide(version: string): Record<string, unknown> {
  const commands: AgentCommand[] = HUBS.flatMap((hub) =>
    hub.leaves.map((leaf) => ({
      name: leaf.command,
      door: hub.id,
      runsOn: leaf.onBox ? ("box" as const) : ("this machine" as const),
      summary: leaf.help.split("\n").map((l) => l.trim()).join(" "),
      ...(leaf.subcommands ? { subcommands: leaf.subcommands } : {}),
    })),
  );
  return {
    agent: true,
    version,
    usage: "foxden <command> [options] --agent",
    implies: [...IMPLIED],
    conventions: [
      "stdout is one JSON document per command; branch on `ok`, never on the exit code alone",
      "a refusal carries `error` and `hints`; each hint is a command to run next, the first one recommended",
      "nothing prompts: a missing answer is refused with the flag that gives it",
      "a confirmation is refused with `needsConfirmation` and the plan; pass --yes only once your user has agreed",
      "secrets never go on argv: `init --env-file <file>` and `config import <file>` read them from a file or stdin",
      "a box command needs a server: --host user@host, --box <saved name>, or `foxden connect` once",
      "`logs` is searchable: --grep/--exclude (text or /regex/), --errors or --level, -C, --since; each line has service and level",
      "`logs --follow` is a stream, so it prints text, not JSON; `logs` without it never follows",
      "`foxden ask \"<goal>\" --agent` plans a goal (rules, no AI model) and refuses a change without --yes; a step that cannot be undone or spends money is never run without a typed confirmation, so never under --agent",
      "`foxden help <command> --agent` is that command's own usage",
    ],
    start: [
      { run: "foxden next --agent", why: "the one command to run now, judged from this machine and the box" },
      { run: "foxden list --agent", why: "every product, what it needs, how it installs" },
      { run: "foxden connect user@host --agent", why: "save the server every box command then runs on" },
      { run: "foxden init --env-file install.env --agent", why: "install unattended: FOXDEN_DOMAIN=…, one a line" },
      { run: "foxden checkup --agent", why: "one verdict: doctor, status, mail and backups" },
      { run: 'foxden ask "fix my box" --dry-run --agent', why: "say what you want done: the plan it would run, as a document, nothing run" },
    ],
    exitCodes: {
      "0": "it worked",
      "1": "it ran and failed (a check failed, a health gate did not pass)",
      "2": "the command was wrong, or it needs a confirmation (--yes) or a value (a flag)",
      "3": "the box is not ready; nothing was touched, and a hint names the fix",
      "130": "cancelled",
    },
    commands,
  };
}
