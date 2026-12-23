/**
 * Argv hygiene, in one place. Three rules, none of which used to hold:
 *  - **`--help` belongs to the command** (`main` matched it before dispatch).
 *    Help asked for goes to stdout on exit 0; usage printed for a mis-type goes
 *    to stderr with exit 2: a pipe must tell an answer from an error.
 *  - **An unknown flag is a usage error.** Hand-rolled parsers ignored what they
 *    did not recognise: `init --dryrun` installed for real, `status --jsn`
 *    printed prose to a script wanting JSON. `checkFlags` is the shared gate.
 *  - **A word too many is one too**: `logs app junk` answered about `app`, exit 0.
 * A validator, not a parser: commands keep their own loops; this only says
 * whether argv's words are known.
 */

import { emitJson, failJson, foldHelp, help } from "./json.ts";
import type { Capabilities } from "./capabilities.ts";
import { asciify } from "./render.ts";

/** `--flag=value` → `--flag value` before a `--`. Boolean globals are left
 * alone so `--json=1` is still refused; values keep their own `=`. */
export function expandEquals(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      out.push(...args.slice(i));
      break;
    }
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    if (eq > 2 && !GLOBAL_FLAGS.boolean.includes(arg.slice(0, eq))) {
      out.push(arg.slice(0, eq), arg.slice(eq + 1));
    } else {
      out.push(arg);
    }
  }
  return out;
}

/** `--help` / `-h`, wherever it appears. */
export function wantsHelp(args: readonly string[]): boolean {
  return args.includes("--help") || args.includes("-h");
}

/** `--json` straight off argv: a refusal before parsing still owes a machine
 * caller a document. */
export function wantsJson(args: readonly string[]): boolean {
  return args.includes("--json");
}

export interface FlagSpec {
  boolean?: readonly string[];
  valued?: readonly string[];
  /** Positional words read; one more is a usage error, not a word to drop. A
   * function when the limit depends on the words; undefined = uncounted. */
  positionals?: number | ((words: readonly string[]) => number);
}

/** Flags every command tolerates: listed so a command that never looks at
 * them still does not refuse them. */
export const GLOBAL_FLAGS: { boolean: readonly string[]; valued: readonly string[] } = {
  boolean: [
    "--json",
    "--quiet",
    "--non-interactive",
    "--interactive",
    "--yes",
    "-y",
    // Agent mode (`src/agent.ts`): `main` folds it into --json/--non-interactive/--quiet before a command sees argv.
    "--agent",
    // Every question with a recommended answer takes it (`term/ask.ts`); confirmations stay `--yes`'s.
    "--recommended",
    "--no-fox",
    "--no-anim",
    // Presentation: `--no-color`/`--color` are clig.dev's spelling of NO_COLOR.
    "--no-color",
    "--color",
    "--ascii",
    "--light",
    // Escape hatch for a restricted-egress box (`src/network.ts`); every
    // command but support-bundle used to refuse it.
    "--offline",
    // Every child process foxden starts, with its exit and time, on stderr (`LocalRunner`).
    "--debug",
    "--help",
    "-h",
  ],
  valued: ["--host", "--box", "--server", "--identity", "--jump", "--product", "--app", "--theme"],
};

/** An echoed argument, bounded: a 3 kB paste in an error message is unreadable
 * and bloats any log capturing stderr. */
export function truncateArg(value: string, max = 60): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

function merge(spec: FlagSpec): { boolean: readonly string[]; valued: readonly string[] } {
  return {
    boolean: [...GLOBAL_FLAGS.boolean, ...(spec.boolean ?? [])],
    valued: [...GLOBAL_FLAGS.valued, ...(spec.valued ?? [])],
  };
}

/** Levenshtein over names, failing path only. A transposition counts as ONE
 * edit (`mpc`→`mcp`): the typo people make, that plain distance double-charges. */
export function editDistance(a: string, b: string): number {
  let twoBack: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        previous[j]! + 1,
        row[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j]!, twoBack[j - 2]! + 1);
      }
    }
    twoBack = previous;
    previous = row;
  }
  return previous[b.length]!;
}

/**
 * The nearest candidate, or null. A wrong suggestion is worse than none (`info`
 * offered `init`, the install wizard; `bogus` offered `logs`), so:
 *  - under three characters, nothing (`-j` was answered with `-y`);
 *  - wrong by at most a third of itself: keeps `statsu`→`status`, drops
 *    `bogus`→`logs` and `info`→`init`;
 *  - a candidate the input starts or mostly covers is a short spelling, not a
 *    typo: bare `includes` was too generous (`port`→`support-bundle`);
 *  - ties go to the SHORTEST candidate (`log` → `logs`, not `login`);
 *  - case is not a difference.
 */
export function didYouMean(input: string, candidates: readonly string[]): string | null {
  const word = input.toLowerCase();
  if (word.length < 3) return null;
  const limit = Math.max(1, Math.floor(word.length / 3));
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const short = lower.startsWith(word) || (lower.includes(word) && word.length >= lower.length * 0.7);
    const distance = short ? 0 : editDistance(word, lower);
    if (distance < bestDistance || (distance === bestDistance && best !== null && candidate.length < best.length)) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return bestDistance <= limit ? best : null;
}

/** Null when argv is clean, else the refusal for stderr and exit 2. `--` ends
 * flag parsing. */
export function checkFlags(
  command: string,
  args: readonly string[],
  spec: FlagSpec = {},
): string | null {
  const { boolean: booleans, valued } = merge(spec);
  const known = [...booleans, ...valued];
  const positionals: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      positionals.push(arg);
      continue;
    }

    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg : arg.slice(0, eq);

    if (valued.includes(name)) {
      if (eq !== -1) continue; // --host=box carries its own value
      const value = args[i + 1];
      // A bare `-` is a value (stdin, by convention), not a flag.
      if (value === undefined || (value.startsWith("-") && value !== "-")) {
        return (
          `${command}: ${name} needs a value.\n` +
          `  → e.g. \`${name} <value>\`, or drop the flag. Run \`${command} --help\`.`
        );
      }
      i++; // the value is not itself a flag
      continue;
    }

    if (booleans.includes(name)) {
      if (eq !== -1) {
        return `${command}: ${name} takes no value; write \`${name}\` on its own.`;
      }
      continue;
    }

    // One dash where two were meant; the doubled spelling wins before edit
    // distance (which offers `-h` for `-help`).
    const doubled = /^-[^-]/.test(name) && known.includes(`-${name}`) ? `-${name}` : null;
    const suggestion = doubled ?? didYouMean(name, known);
    return (
      `${command}: unknown option "${truncateArg(name)}".` +
      (suggestion ? ` Did you mean \`${suggestion}\`?` : "") +
      `\n  → run \`${command} --help\` for the options this command takes.`
    );
  }

  // One word too many: `logs app junk` used to answer about `app`, exit 0.
  if (spec.positionals !== undefined) {
    const limit = typeof spec.positionals === "number" ? spec.positionals : spec.positionals(positionals);
    if (positionals.length > limit) {
      const extra = positionals[limit]!;
      return (
        `${command}: unexpected extra argument "${truncateArg(extra)}"; ` +
        `this command takes ${limit === 0 ? "no word after it" : `${limit === 1 ? "one" : limit} at a time`}.\n` +
        `  → run \`${command} --help\` for the form it takes.`
      );
    }
  }
  return null;
}

/** `checkFlags` through the one refusal helper, with its exit code; null = clean. */
export function flagFailure(
  command: string,
  args: readonly string[],
  caps: Capabilities,
  spec: FlagSpec = {},
): number | null {
  const message = checkFlags(command, args, spec);
  if (message === null) return null;
  return failJson(wantsJson(args), message, { caps });
}

/** Set while `readUsage` asks a command for its help: the text comes here instead of going to a stream. */
let usageReader: ((usage: string) => void) | null = null;

/** A command's usage text, by running it with `--help`: what tab completion reads its flags from. Nothing is
 * written; a command whose help does not go through `emitHelp` answers null. */
export async function readUsage(runHelp: () => Promise<unknown>): Promise<string | null> {
  let usage: string | null = null;
  usageReader = (text) => {
    usage = text;
  };
  try {
    await runHelp();
  } finally {
    usageReader = null;
  }
  return usage;
}

/** `--help` on whichever channel was asked for. Commands read `--help` before
 * `--json` (help must never be refused by a platform check, audit 1.1), so
 * `status --help --json` handed scripts 40 lines of prose at exit 0. The
 * document is a SUCCESS: `{"ok":false}` would make `--json` a footgun on the
 * one call that must never fail. Lives here, not beside `help()`, because
 * `json.ts` importing `wantsJson` back would be a cycle. */
export function emitHelp(args: readonly string[], command: string, usage: string, caps: Capabilities): number {
  if (usageReader !== null) {
    usageReader(usage);
    return 0;
  }
  if (!wantsJson(args)) {
    help(foldHelp(usage, caps.columns), caps);
    return 0;
  }
  emitJson({ command, usage: asciify(caps, usage) });
  return 0;
}
