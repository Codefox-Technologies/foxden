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
import { COMMANDS } from "./surface.ts";
import type { Env } from "./term/capabilities.ts";
import { GLOBAL_FLAGS } from "./term/usage.ts";

const AGENT_FLAG = "--agent";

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
export function commandWord(args: readonly string[]): string | undefined {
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

/** The document bare `foxden --agent` prints: enough to drive foxden without reading its prose help. */
export function agentGuide(version: string): Record<string, unknown> {
  return {
    agent: true,
    version,
    usage: "foxden <command> [app] [options] --agent",
    implies: [...IMPLIED],
    commands: COMMANDS.map((c) => ({
      name: c.word,
      ...(c.takes ? { takes: c.takes } : {}),
      summary: c.line,
      runsOn: c.onServer ? "the server" : "this computer",
      ...(c.subcommands ? { subcommands: c.subcommands } : {}),
    })),
    conventions: [
      "stdout is one JSON document per command; branch on `ok`, never on the exit code alone",
      "a refusal carries `error` and `hints`; each hint is a command to run next, the first one recommended",
      "nothing prompts: a missing answer is refused with the flag that gives it",
      "a confirmation is refused with `needsConfirmation` and the plan; pass --yes only once your user has agreed",
      "an app is a word after the command: `foxden logs customers --agent`; `foxden install --list --agent` has every app and its names",
      "a command works on the server you are on, or the one saved with `foxden server add`; --server <name|user@host> names another",
      "before asking your user for any value, run `foxden install --answers --agent`: each answer says `who` supplies it (foxden makes it, you decide it, or only the person can), where to look first, the provider page and steps, and what blank does; most can be left blank and added later in Admin",
      "never ask for a secret foxden makes (APP_SECRET, database passwords, updater secrets): `foxden settings about <KEY>` and `foxden settings list <app> --json` mark them `who: foxden`",
      "secrets never go on argv: `install --env-file <file>` and `settings import <file>` read them from a file or stdin",
      "`logs` is searchable: --grep/--exclude (text or /regex/), --errors or --level, -C, --since; each line has service and level",
      "`logs --follow` is a stream, so it prints text, not JSON; `logs` without it never follows",
      "`foxden help <command> --agent` is that command's own usage",
    ],
    start: [
      { run: "foxden status --agent", why: "how every app on the server is doing" },
      { run: "foxden install --list --agent", why: "every app, what it is for and what it needs" },
      { run: "foxden install --answers --agent", why: "what an install takes and where every value comes from; no server needed" },
      { run: "foxden install customers --template > install.env", why: "the answers file, required lines first, every optional one commented" },
      { run: "foxden server add user@host --agent", why: "save the server every command then works on" },
      { run: "foxden install --non-interactive --env-file install.env --yes --agent", why: "install unattended from that file" },
    ],
    exitCodes: {
      "0": "it worked",
      "1": "it ran and failed",
      "2": "the command was wrong, or it needs a confirmation (--yes) or a value (a flag)",
      "3": "the server is not ready; nothing was touched, and a hint names the fix",
      "130": "cancelled",
    },
  };
}
