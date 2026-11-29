/**
 * Reading `foxden ask`'s argv: the goal's words, and the flags a step inherits.
 * Pure, and small enough for `main.ts` to load when it routes `ask`, so the command's own chunk stays lazy.
 */
import { GLOBAL_FLAGS } from "../term/usage.ts";

/** Booleans a dispatched step keeps from the run that spawned it. The rest (`--json`, `--yes`, `--quiet`,
 * `--dry-run`, prompts) are `ask`'s own: a step gets `--yes` only from the executor, once the person agreed. */
const CARRIED_BOOLEANS = new Set(["--offline", "--debug", "--no-color", "--ascii"]);

/** The flags a step runs with: the box, identity, product and theme flags with their values, plus a few switches. */
export function carriedFlags(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (GLOBAL_FLAGS.valued.includes(arg)) {
      const value = args[i + 1];
      if (value !== undefined) out.push(arg, value);
      i++;
    } else if (CARRIED_BOOLEANS.has(arg)) {
      out.push(arg);
    }
  }
  return out;
}

/** The words of the goal: every positional that is not a flag or a valued flag's value. */
export function goalWords(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (GLOBAL_FLAGS.valued.includes(arg)) {
      i++;
      continue;
    }
    if (!arg.startsWith("-")) out.push(arg);
  }
  return out;
}
