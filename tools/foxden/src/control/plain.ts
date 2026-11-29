/**
 * A command's refusal as Codefox Admin's console shows it to a person.
 *
 * A `foxden` command writes for a terminal: `foxden backup offsite: … Nothing was changed.` and, under it, `→` lines
 * that say what to run next. Under `--json` the whole text is `error` and the `→` lines are repeated as `hints`. The
 * console put the two side by side, so a person read the same advice twice, with an arrow, a command name and an
 * exit code in it. What leaves the control service is therefore made plain here, once:
 *
 *  - `error` is the sentence alone: no `→` line, no `foxden <command>:` or operation name in front, no usage text,
 *    no exit code;
 *  - `hints` are what to do about it, each a sentence of its own, and never a command: the console acts with buttons,
 *    so a hint that names one is dropped rather than shown to someone who has no terminal.
 *
 * Pure text. The command's own document, as a terminal or a script reads it, is not changed.
 */
import { OPS, READS } from "./contract.ts";

const NAMED = new RegExp(`^(?:${[...OPS, ...READS].join("|")}): `);

const isHint = (line: string): boolean => line.startsWith("→") || line.startsWith("->");

/** The sentence of a refusal: its lines up to any usage text, without the hints, the command's name or an exit code. */
export function plainError(message: string): string {
  const lines = message.split("\n").map((line) => line.trim());
  const usage = lines.findIndex((line) => /^foxden[ a-z-]*: usage:/i.test(line));
  return (usage === -1 ? lines : lines.slice(0, usage))
    .filter((line) => line !== "" && !isHint(line))
    .join(" ")
    .replace(/^foxden(?: [a-z][a-z-]*)*: /, "")
    .replace(NAMED, "")
    .replace(/\s*\(exit \d+\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** What to do about a refusal, as sentences. A hint that is a command to run (it names `foxden`, or quotes one in
 * backticks) is for a terminal and is left out. */
export function plainHints(hints: unknown): string[] {
  if (!Array.isArray(hints)) return [];
  return hints
    .filter((hint): hint is string => typeof hint === "string")
    .map((hint) => hint.replace(/^(→|->)\s*/, "").trim())
    .filter((hint) => hint !== "" && !/\bfoxden\b|`/.test(hint))
    .map((hint) => hint.replace(/,? then run it again\.?$/i, "").replace(/\s+/g, " "))
    .map((hint) => `${hint.charAt(0).toUpperCase()}${hint.slice(1)}${/[.!?]$/.test(hint) ? "" : "."}`);
}

/** A failed job's or read's document with every `error` and `hints` in it made plain, however deep (a job over
 * several products or steps carries one document each). Nothing else in it is touched. */
export function plainFailure<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => plainFailure(item, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "error" && typeof item === "string") out[key] = plainError(item);
    else if (key === "hints" && Array.isArray(item)) out[key] = plainHints(item);
    else out[key] = plainFailure(item, depth + 1);
  }
  return out as T;
}
