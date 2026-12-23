/**
 * The fix-it loop's data side (plan §5): which failing doctor rows carry a
 * runnable fix, and the gate every such run crosses.
 * SECURITY: `CheckResult.fix` is prose quoting the box, so splitting it into
 * argv would be the banned shell-line composition: it is only ever text to
 * show. What runs is `fixCommand.argv`, a literal array, dispatched through
 * `main.ts`'s command map; `dispatchFix` refuses a non-command `argv[0]`,
 * anything that could smuggle a second line, and every flag that names a server.
 * Pinned by check 7 of scripts/security-check.sh. Pure: no runner, fs or
 * `process`: so `status` is the only caller with a side effect.
 */
import type { CheckResult } from "./doctor/checks.ts";

export interface RunnableFix {
  id: string;
  /** The words after `foxden`, verbatim from the check. */
  argv: readonly string[];
  /** The check's own prose, shown beside the run: never parsed. */
  prose?: string;
}

/** Non-pass rows carrying a `fixCommand`; prose alone shows the card only. */
export function runnableFixes(results: readonly CheckResult[]): RunnableFix[] {
  const out: RunnableFix[] = [];
  for (const r of results) {
    if (r.status === "pass" || !r.fixCommand) continue;
    const runnable: RunnableFix = { id: r.id, argv: r.fixCommand.argv };
    if (r.fix !== undefined) runnable.prose = r.fix;
    out.push(runnable);
  }
  return out;
}

export type Dispatch = { ok: true; code: number } | { ok: false; why: string };

/** Run one fix as if it had been typed. Refuses rather than
 * guesses: an unknown first word, an empty argv, an element carrying NUL or a
 * line break (the bytes that make a second command downstream), or one naming
 * a target: a fix runs against the box doctor read, never another. */
export async function dispatchFix(
  runnable: Pick<RunnableFix, "argv">,
  commandNames: ReadonlySet<string>,
  run: (name: string, args: string[]) => Promise<number>,
): Promise<Dispatch> {
  const argv = runnable.argv;
  if (!Array.isArray(argv) || argv.length === 0) return { ok: false, why: "nothing to run: the argv is empty" };
  for (const word of argv) {
    if (typeof word !== "string") return { ok: false, why: "the argv carries a non-string" };
    if (/[\0\r\n]/.test(word)) return { ok: false, why: "the argv carries a NUL or a line break" };
    if (/^--(host|identity|jump|box|server)(=|$)/.test(word)) return { ok: false, why: `the argv would retarget the server (\`${word}\`)` };
  }
  const name = argv[0]!;
  if (!commandNames.has(name)) return { ok: false, why: `\`${name}\` is not a foxden command` };
  return { ok: true, code: await run(name, argv.slice(1)) };
}

