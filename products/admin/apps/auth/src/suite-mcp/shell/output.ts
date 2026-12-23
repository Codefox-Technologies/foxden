import { FILE_URI_PREFIX } from "../files";
import { textResult } from "../results";
import { effect } from "../toolindex";
import type { UpstreamTool } from "../types";
import { flagLines } from "./args";
import type { Kept } from "./mounts";
import type { ShellEnd } from "./process";

const ANSWER_MAX_CHARS = 4_000_000;

export type Output = { stdout: string; stderr: string; exitCode: number };
export const out = (stdout: string): Output => ({ stdout: stdout.endsWith("\n") || !stdout ? stdout : `${stdout}\n`, stderr: "", exitCode: 0 });
export const fail = (stderr: string, exitCode = 1): Output => ({ stdout: "", stderr: stderr.endsWith("\n") ? stderr : `${stderr}\n`, exitCode });

export function toolHelp(tool: UpstreamTool, usage: string): string {
  const flags = flagLines(tool.inputSchema);
  return [
    `${usage} [${effect(tool.annotations)}]`,
    tool.description ?? "",
    "",
    flags.length ? `Flags:\n${flags.join("\n")}` : "It takes no flags.",
    "",
    "Or all of them as JSON: --json '{...}', or --json - to read it from stdin.",
  ].join("\n");
}

type Block = { type?: unknown; text?: unknown; name?: unknown; uri?: unknown };
const blocksOf = (result: unknown): Block[] => {
  const content = (result as { content?: unknown } | null)?.content;
  return Array.isArray(content) ? (content as Block[]) : [];
};
const wordsIn = (result: unknown) => blocksOf(result).map((c) => (typeof c.text === "string" ? c.text : "")).filter(Boolean).join("\n");

export const toWords = (result: unknown): Output => ((result as { isError?: unknown } | null)?.isError === true ? fail(wordsIn(result)) : out(wordsIn(result)));

function dataIn(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Its data as JSON, or its words; a refusal on stderr. `said` is what this script has been told already. */
export function toOutput(result: unknown, said: Set<string>): Output {
  if ((result as { isError?: unknown } | null)?.isError === true) return fail(wordsIn(result) || "refused");
  const structured = (result as { structuredContent?: unknown } | null)?.structuredContent;
  const [first, ...more] = blocksOf(result).flatMap((c) => (typeof c.text === "string" ? [c.text] : []));
  // What is said beside the data (whose words these are) goes to stderr: `jq` reads stdout.
  const lead = structured !== undefined || first === undefined ? structured : dataIn(first);
  const beside = structured !== undefined || typeof lead === "object" ? more : [];
  const data = beside.length || more.length === 0 ? lead : wordsIn(result);
  const stdout = typeof data === "string" ? data : (JSON.stringify(data) ?? "");
  if (stdout.length > ANSWER_MAX_CHARS) return fail(`The answer is ${Math.round(stdout.length / 1e6)} MB, more than a script takes at once: ask for less of it (a limit, a page, fewer fields).`);
  // Bytes never come into a script. A file the app returned is in the person's files by now, except on a
  // read-only connection.
  const files = blocksOf(result).filter((c) => c.type === "resource_link" && typeof c.name === "string" && String(c.uri).startsWith(FILE_URI_PREFIX));
  return { ...out(stdout), stderr: beside.filter((words) => !said.has(words) && said.add(words)).map((words) => `${words}\n`).join("") + files.map((c) => `kept as /files/${String(c.name)} (${String(c.uri).slice(FILE_URI_PREFIX.length)})\n`).join("") };
}

export function scriptAnswer(end: ShellEnd, kept: readonly Kept[]) {
  const refused = kept.some((k) => k.outcome === "refused");
  const exitCode = refused && end.exitCode === 0 ? 1 : end.exitCode;
  const parts = [
    end.stdout.trimEnd(),
    end.stderr.trim() ? `[stderr]\n${end.stderr.trimEnd()}` : "",
    kept.length ? `[files]\n${kept.map((k) => `${k.outcome === "refused" ? "NOT SAVED" : k.outcome} ${k.path}${k.notes.map((n) => `\n  ${n}`).join("")}`).join("\n")}` : "",
    exitCode !== 0 ? `[exit ${exitCode}]` : "",
  ].filter(Boolean);
  return { ...textResult(parts.join("\n\n") || "(no output)"), ...(exitCode !== 0 ? { isError: true } : {}) };
}
