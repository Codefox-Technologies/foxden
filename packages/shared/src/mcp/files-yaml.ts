/**
 * The YAML a folder's files are written in. YAML 1.2's core schema only: one document, no custom tags, no merge
 * keys, string keys. A repeated key is an error, and so is an alias: a few hundred bytes of them can stand for
 * gigabytes. So is a number that would not be written back as it stands (`0044`, `+4420`, `1.0`): it may be a
 * phone number, and only quotes keep it whole.
 * `yaml` is an optional peer, installed by a product that has such a folder.
 */
import { Composer, type CST, type Document, isNode, isScalar, Lexer, LineCounter, Parser, stringify, visit } from "yaml";
import { DEFAULT_MAX_DEPTH, exceedsShapeLimits } from "../http/body.ts";
import { fileTextProblem, type FileProblem } from "./files.ts";

/** The most YAML one file may hold, in characters. The parser takes seconds over a megabyte of nonsense, on the product's own thread. */
const YAML_MAX_CHARS = 256_000;

/** The most problems one answer lists: past this a writer starts over rather than reads on. */
const MAX_PROBLEMS = 20;

/** A schema's complaint about a value, as zod gives it. */
export interface ValueIssue {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

type YamlFile =
  /** `problems` puts a schema's issues on the lines of this text, for a `FileWrite` that refuses. */
  | { ok: true; value: unknown; problems: (issues: readonly ValueIssue[]) => FileProblem[] }
  | { ok: false; problems: FileProblem[] };

/** The nearest thing in the file to `path`: the value there, or what it is missing from. */
function lineOf(doc: Document, lines: LineCounter, path: readonly PropertyKey[]): number | undefined {
  for (let depth = path.length; depth >= 0; depth--) {
    const node = depth === 0 ? doc.contents : doc.getIn(path.slice(0, depth), true);
    if (isNode(node) && node.range) return lines.linePos(node.range[0]).line;
  }
  return undefined;
}

/**
 * Asked before anything is composed: the composer recurses, and a few kilobytes of `- - - -` run it out of stack
 * where V8 ends the whole process.
 */
function nestsTooDeep(token: CST.Token): boolean {
  const stack: Array<[CST.Token, number]> = [[token, 0]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop()!;
    if (depth > DEFAULT_MAX_DEPTH) return true;
    if (node.type === "document" && node.value) stack.push([node.value, depth]);
    if (!("items" in node)) continue;
    for (const item of node.items) {
      if ("key" in item && item.key) stack.push([item.key, depth + 1]);
      if (item.value) stack.push([item.value, depth + 1]);
    }
  }
  return false;
}

/**
 * Null when it nests too deeply. The parser's own stack says so while it reads, so a flood of `[[[[` is refused at
 * its start; `nestsTooDeep` then counts exactly.
 */
function tokensOf(text: string, lines: LineCounter): CST.Token[] | null {
  const parser = new Parser(lines.addNewLine);
  const tokens: CST.Token[] = [];
  lines.addNewLine(0);
  for (const lexeme of new Lexer().lex(text)) {
    tokens.push(...parser.next(lexeme));
    // The document, and a key or value being read, stand on the stack beside what they nest in.
    if (parser.stack.length > DEFAULT_MAX_DEPTH + 8) return null;
  }
  tokens.push(...parser.end());
  return tokens.some(nestsTooDeep) ? null : tokens;
}

/** Repeated keys, aliases and numbers that lose their form, read in one pass: the parser's own check of repeated keys takes a minute over a map of 60,000. */
function misuse(doc: Document, lines: LineCounter): FileProblem[] {
  const problems: FileProblem[] = [];
  const say = (node: { range?: [number, number, number] | null }, message: string) => {
    problems.push({ path: "", ...(node.range ? { line: lines.linePos(node.range[0]).line } : {}), message });
    return problems.length < MAX_PROBLEMS ? undefined : visit.BREAK;
  };
  visit(doc, {
    Alias: (_, node) => say(node, "An alias (*name) is not read here: write the value out."),
    Scalar: (_, node) =>
      typeof node.value === "number" && node.source !== undefined && node.source !== String(node.value)
        ? say(node, `${node.source.slice(0, 60)} would be read as the number ${node.value}. Put it in quotes to keep it as it is written, or write ${node.value}.`)
        : undefined,
    Map: (_, map) => {
      const seen = new Set<unknown>();
      for (const { key } of map.items) {
        if (!isScalar(key)) continue;
        if (seen.has(key.value) && say(key, `The key ${String(key.value).slice(0, 60)} is here twice.`)) return visit.BREAK;
        seen.add(key.value);
      }
      return undefined;
    },
  });
  return problems;
}

export function parseYamlFile(text: string): YamlFile {
  const refuse = (message: string, line?: number): YamlFile => ({ ok: false, problems: [{ path: "", ...(line ? { line } : {}), message }] });
  const unfit = text.length > YAML_MAX_CHARS ? `The file is longer than ${YAML_MAX_CHARS} characters.` : fileTextProblem(text);
  if (unfit) return refuse(unfit);
  const lines = new LineCounter();
  let doc: Document;
  let value: unknown;
  try {
    const tokens = tokensOf(text, lines);
    if (!tokens) return refuse("The file is nested too deeply.");
    const composer = new Composer({
      version: "1.2",
      schema: "core",
      customTags: null,
      resolveKnownTags: false,
      merge: false,
      stringKeys: true,
      uniqueKeys: false,
    });
    const [first, second] = [...composer.compose(tokens, true, text.length)];
    if (second) return refuse("One file holds one document: take out the --- line.", lines.linePos(second.range[0]).line);
    doc = first!;
    // An unknown tag is only a warning to the parser; here it is a mistake.
    const wrong = [...doc.errors, ...doc.warnings].slice(0, MAX_PROBLEMS);
    if (wrong.length > 0) {
      return { ok: false, problems: wrong.map((e) => ({ path: "", line: lines.linePos(e.pos[0]).line, message: e.message })) };
    }
    const misused = misuse(doc, lines);
    if (misused.length > 0) return { ok: false, problems: misused };
    value = doc.toJS({ maxAliasCount: 0 });
  } catch {
    return refuse("The file could not be read as YAML.");
  }
  if (exceedsShapeLimits(value)) return refuse("The file is nested too deeply, or has a list that is too long.");
  return {
    ok: true,
    value,
    problems: (issues) =>
      issues.slice(0, MAX_PROBLEMS).map((issue) => {
        const line = lineOf(doc, lines, issue.path);
        return { path: issue.path.map(String).join("."), ...(line ? { line } : {}), message: issue.message };
      }),
  };
}

/** A value as the file `read` answers: long lines whole, several lines as a block, so `sed` and a diff work on it. */
export const formatYamlFile = (value: unknown): string =>
  stringify(value, { version: "1.2", schema: "core", lineWidth: 0, aliasDuplicateObjects: false });
