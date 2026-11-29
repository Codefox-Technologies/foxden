/**
 * MCP parity: everything a person can do or read on a screen, an agent can do or read through a tool.
 *
 * The rule (product owner): every inch of the workspace is reachable through the `foxden` gateway,
 * with no exception for small things. A product proves it with a committed `mcp-parity.json` beside its
 * `mcp-contract.json`, and a test that fails when the two drift:
 *
 * - `scanOperations` lists every operation a screen can trigger, read from the source with no code run: each page
 *   (`page:/deals/[id]`), each handler of a route (`route:POST /api/deals`), each export of a `"use server"` file
 *   (`action:src/app/(crm)/deals/actions.ts#moveDeal`), and for a NestJS API each controller method.
 * - The map names, for each operation, the tool (or tools) that does the same thing, or an exemption.
 * - `checkParity` fails an operation the map does not name (a new button with no tool), a map entry for an
 *   operation that is gone, a tool that is not in the contract, and an exemption of a kind it does not know.
 *
 * An exemption is one of four kinds, and nothing else: `machine` (called by another machine, never by a person
 * on a screen: a webhook, a feed, a health check, the gateway's own MCP endpoint, a cron), `browser` (the act is
 * a browser's by nature: the sign-in page and its callbacks, a third party's OAuth consent, the console's live
 * audio), `visitor` (the outside person's own surface, reached by their link, not the workspace's: a form a
 * respondent fills, a document a signer signs, a public share page), `human` (the product refuses an agent here on
 * purpose, as an oversight control a person put in: publishing a roadmap, overriding a gate, changing a management
 * grant; the `why` names the guard, so lifting one is a visible decision, never a side effect of adding a tool).
 * Any other read or write the workspace's own people do is never exempt: it has a tool.
 *
 * `UPDATE_MCP_PARITY=1` writes each new operation into the map as `null` and drops the gone ones, so the file
 * lists what needs a tool; a `null` still fails the check until someone names the tool or the exemption.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const EXEMPT_KINDS = ["machine", "browser", "visitor", "human"] as const;
export type ExemptKind = (typeof EXEMPT_KINDS)[number];

/** What the map says about one operation. `null` is an operation still waiting for its tool. */
export type ParityEntry = string | string[] | { exempt: ExemptKind; why: string } | null;
export type ParityMap = Record<string, ParityEntry>;

export interface ScanOptions {
  /** The product's root directory, absolute. Every path in an operation id is relative to it. */
  root: string;
  /** Next.js app directories, relative to root (`app`, `src/app`). Pages and route handlers are read here. */
  appDirs?: string[];
  /** Directories, relative to root, whose `"use server"` files are server actions. Defaults to every app dir and `lib`/`src`. */
  actionDirs?: string[];
  /** NestJS source directories, relative to root, whose `*.controller.ts` files are an HTTP API. */
  nestDirs?: string[];
  /** A path segment that is never scanned (tests, fixtures). `node_modules` is always skipped. */
  skip?: RegExp;
}

const SKIP_ALWAYS = /(^|[\\/])(node_modules|\.next|dist|coverage|__tests__|__mocks__)([\\/]|$)/;
const TEST_FILE = /\.(test|spec|int\.test|e2e)\.[cm]?tsx?$/;
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function walk(dir: string, skip?: RegExp): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (SKIP_ALWAYS.test(path) || (skip && skip.test(path))) continue;
    const stat = statSync(path);
    if (stat.isDirectory()) out.push(...walk(path, skip));
    else if (/\.[cm]?tsx?$/.test(name) && !TEST_FILE.test(name)) out.push(path);
  }
  return out;
}

const posix = (p: string): string => p.split(sep).join("/");

/** The URL a file under an app directory answers: route groups and parallel slots leave no segment. */
export function urlOf(appDir: string, file: string): string {
  const segments = posix(relative(appDir, file)).split("/").slice(0, -1);
  const kept = segments.filter((s) => !(s.startsWith("(") && s.endsWith(")")) && !s.startsWith("@"));
  return `/${kept.join("/")}`;
}

/** Comments and string contents out, so a word in either never reads as code. Keeps line structure. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** True when the file's first statement is the `"use server"` directive. */
export function isServerActionFile(source: string): boolean {
  return /^\s*(["'])use server\1\s*;?/.test(stripComments(source));
}

/** The names a module exports as values (functions, consts, re-exports); types are skipped. */
export function exportedNames(source: string): string[] {
  const code = stripComments(source);
  const names = new Set<string>();
  for (const m of code.matchAll(/^\s*export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm)) names.add(m[1]!);
  for (const m of code.matchAll(/^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]!);
  for (const m of code.matchAll(/^\s*export\s+(?:const|let|var)\s+\{([^}]*)\}/gm)) {
    for (const part of m[1]!.split(",")) {
      const name = part.split(":").pop()?.split("=")[0]?.trim();
      if (name) names.add(name);
    }
  }
  for (const m of code.matchAll(/^\s*export\s+(type\s+)?\{([^}]*)\}/gm)) {
    if (m[1]) continue;
    for (const part of m[2]!.split(",")) {
      const trimmed = part.trim();
      if (!trimmed || trimmed.startsWith("type ")) continue;
      const name = trimmed.split(/\s+as\s+/).pop()!.trim();
      if (name) names.add(name);
    }
  }
  return [...names].sort();
}

/** Each handler a NestJS controller declares, as `METHOD /prefix/path`. */
export function nestRoutes(source: string): string[] {
  const code = stripComments(source);
  const out: string[] = [];
  const controller = /@Controller\(\s*(?:(["'`])([^"'`]*)\1|\{[^}]*path\s*:\s*(["'`])([^"'`]*)\3[^}]*\})?\s*\)/g;
  const marks = [...code.matchAll(controller)].map((m) => ({ at: m.index!, prefix: m[2] ?? m[4] ?? "" }));
  const method = /@(Get|Post|Put|Patch|Delete)\(\s*(?:(["'`])([^"'`]*)\2)?\s*\)/g;
  for (const m of code.matchAll(method)) {
    const owner = marks.filter((c) => c.at < m.index!).pop();
    const parts = [owner?.prefix ?? "", m[3] ?? ""].map((p) => p.replace(/^\/+|\/+$/g, "")).filter(Boolean);
    out.push(`${m[1]!.toUpperCase()} /${parts.join("/")}`);
  }
  return out;
}

/** Every operation a screen of this product can trigger, as stable ids, sorted. */
export function scanOperations(opts: ScanOptions): string[] {
  const ops = new Set<string>();
  const appDirs = opts.appDirs ?? [];
  for (const dir of appDirs) {
    const abs = join(opts.root, dir);
    for (const file of walk(abs, opts.skip)) {
      const base = file.split(sep).pop()!;
      if (/^page\.[cm]?tsx?$/.test(base)) ops.add(`page:${urlOf(abs, file)}`);
      if (/^route\.[cm]?tsx?$/.test(base)) {
        const names = exportedNames(readFileSync(file, "utf8"));
        for (const m of HTTP_METHODS) if (names.includes(m)) ops.add(`route:${m} ${urlOf(abs, file)}`);
      }
    }
  }
  const actionDirs = opts.actionDirs ?? [...appDirs, "lib", "src"];
  const seen = new Set<string>();
  for (const dir of actionDirs) {
    for (const file of walk(join(opts.root, dir), opts.skip)) {
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      if (!isServerActionFile(source)) continue;
      const rel = posix(relative(opts.root, file));
      for (const name of exportedNames(source)) ops.add(`action:${rel}#${name}`);
    }
  }
  for (const dir of opts.nestDirs ?? []) {
    for (const file of walk(join(opts.root, dir), opts.skip)) {
      if (!file.endsWith(".controller.ts")) continue;
      for (const route of nestRoutes(readFileSync(file, "utf8"))) ops.add(`route:${route}`);
    }
  }
  return [...ops].sort();
}

export interface ParityCheck {
  /** Operations a screen can run that the map does not name, or names as `null`. */
  unmapped: string[];
  /** Map entries for operations that no longer exist. */
  stale: string[];
  /** `operation -> tool` pairs whose tool is not in the product's contract. */
  unknownTools: string[];
  /** Exemptions of a kind this file does not know, or with no reason. */
  badExemptions: string[];
}

function isExempt(entry: ParityEntry): entry is { exempt: ExemptKind; why: string } {
  return typeof entry === "object" && entry !== null && !Array.isArray(entry);
}

export function checkParity(ops: readonly string[], map: ParityMap, tools: ReadonlySet<string>): ParityCheck {
  const opSet = new Set(ops);
  const result: ParityCheck = { unmapped: [], stale: [], unknownTools: [], badExemptions: [] };
  for (const op of ops) if (map[op] === undefined || map[op] === null) result.unmapped.push(op);
  for (const [op, entry] of Object.entries(map)) {
    if (!opSet.has(op)) {
      result.stale.push(op);
      continue;
    }
    if (entry === null) continue;
    if (isExempt(entry)) {
      if (!EXEMPT_KINDS.includes(entry.exempt) || typeof entry.why !== "string" || entry.why.trim().length < 10) {
        result.badExemptions.push(op);
      }
      continue;
    }
    const named = Array.isArray(entry) ? entry : [entry];
    if (named.length === 0) result.unmapped.push(op);
    for (const tool of named) if (!tools.has(tool)) result.unknownTools.push(`${op} -> ${tool}`);
  }
  return result;
}

/** Sorted by operation, two-space JSON, one trailing newline: the committed shape. */
export function formatParity(map: ParityMap): string {
  const sorted: ParityMap = {};
  for (const key of Object.keys(map).sort()) sorted[key] = map[key]!;
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

export interface ParityFileCheck extends ParityCheck {
  /** Every problem as one line, for `expect(problems).toEqual([])`. */
  problems: string[];
}

/**
 * The file half, for each product's parity test. `contractFile` is the product's `mcp-contract.json`, whose keys
 * are its tool names. `update` is the caller's `process.env.UPDATE_MCP_PARITY === "1"`: it adds each new
 * operation as `null` and drops gone ones, and never writes a tool or an exemption for anyone.
 */
export function checkParityFile(opts: { file: string; contractFile: string; ops: readonly string[]; update: boolean }): ParityFileCheck {
  const map = (existsSync(opts.file) ? JSON.parse(readFileSync(opts.file, "utf8")) : {}) as ParityMap;
  const tools = new Set(Object.keys(JSON.parse(readFileSync(opts.contractFile, "utf8")) as Record<string, unknown>));
  if (opts.update) {
    const next: ParityMap = {};
    for (const op of opts.ops) next[op] = map[op] === undefined ? null : map[op]!;
    writeFileSync(opts.file, formatParity(next));
    Object.keys(map).forEach((k) => delete map[k]);
    Object.assign(map, next);
  }
  const check = checkParity(opts.ops, map, tools);
  const problems = [
    ...check.unmapped.map((op) => `no MCP tool for ${op}: name the tool in mcp-parity.json, or build it`),
    ...check.stale.map((op) => `mcp-parity.json names ${op}, which no longer exists (UPDATE_MCP_PARITY=1 drops it)`),
    ...check.unknownTools.map((pair) => `mcp-parity.json maps ${pair}, which is not in mcp-contract.json`),
    ...check.badExemptions.map((op) => `${op}: an exemption is { exempt: ${EXEMPT_KINDS.join(" | ")}, why: "<reason>" }`),
  ];
  return { ...check, problems };
}
