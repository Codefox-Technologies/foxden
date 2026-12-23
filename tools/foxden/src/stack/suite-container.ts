/**
 * The suite container (`codefox-suite`, packages/suite): Admin, Fennec, Corsac, Pampas, Culpeo, Cape and Library in
 * one container under one supervisor, each product still its own program. A box that runs it has no per-product
 * compose project for those products, so `status`, `logs` and `restart` ask the container instead:
 *
 * - what is up: the supervisor's status file (`/run/foxden-suite/status.json`, the document its healthcheck reads),
 *   one row per program with its phase, whether it answers its health check and how often it restarted;
 * - one product's logs: the container's lines prefixed `<program> |`, which the supervisor writes for every line;
 * - restarting one product: `supervisor.mjs restart <program>`, which restarts that program and nothing else.
 *
 * Everything crosses the runner as argv. Finding the container never throws: no docker, no container, a dropped link
 * are all "no suite here", so the per-container layout boxes run today keeps its own answers.
 */
import { QUICK_TIMEOUT_MS, type CommandRunner } from "../ports/runner.ts";

/** The label the suite image carries (packages/suite/Dockerfile). */
export const SUITE_LABEL = "ai.codefox.suite";
export const SUITE_STATUS_FILE = "/run/foxden-suite/status.json";
export const SUITE_SUPERVISOR = "/opt/foxden-suite/supervisor.mjs";

/** Which supervisor programs are each product, by manifest id (packages/suite/programs.json). A product absent here is
 * not in the suite. */
export const SUITE_PROGRAMS: Readonly<Record<string, readonly string[] | undefined>> = {
  management: ["admin"],
  fennec: ["fennec"],
  corsac: ["corsac"],
  pampas: ["pampas"],
  communications: ["culpeo"],
  cape: ["cape", "cape-engine"],
  library: ["library", "library-collab", "library-extractor"],
};

export interface SuiteProgram {
  name: string;
  phase: string;
  ready: boolean;
  restarts: number;
}

export type ProgramHealth = "ok" | "warn" | "fail";

/** The same rule as packages/suite/healthcheck.mjs: running and answering, or a run-once program done, is well. A
 * program on its way up is a warning; one waiting out a backoff after a crash, or stopped, is down. */
export function programHealth(p: Pick<SuiteProgram, "phase" | "ready">): ProgramHealth {
  if ((p.phase === "running" && p.ready) || p.phase === "done") return "ok";
  if (p.phase === "running" || p.phase === "preparing" || p.phase === "waiting") return "warn";
  return "fail";
}

/** The words for a program's state a person reads. */
export function programWords(p: SuiteProgram): string {
  const base =
    p.phase === "running" ? (p.ready ? "up" : "running, not answering yet") :
    p.phase === "done" ? "finished" :
    p.phase === "preparing" ? "migrating" :
    p.phase === "backoff" ? "crashed, starting again" :
    p.phase;
  return p.restarts > 0 ? `${base}, restarted ${p.restarts}x` : base;
}

/** The running suite container's name, or null. Found by its label, or by its image's name for a build without it. */
export async function findSuiteContainer(runner: CommandRunner): Promise<string | null> {
  try {
    const res = await runner.run(
      ["docker", "ps", "--format", `{{.Names}}\t{{.Image}}\t{{.Label "${SUITE_LABEL}"}}`],
      { timeoutMs: QUICK_TIMEOUT_MS },
    );
    if (res.code !== 0 || typeof res.stdout !== "string") return null;
    for (const line of res.stdout.split("\n")) {
      const [name, image, label] = line.split("\t").map((t) => t.trim());
      if (!name) continue;
      if (label === "1" || /(^|\/)codefox-suite(:|@|$)/.test(image ?? "")) return name;
    }
  } catch {
    // No docker or no box: no suite here.
  }
  return null;
}

/** The supervisor's programs, in its own order; null when the status file cannot be read or is not its document. */
export function parseSuiteStatus(text: string): SuiteProgram[] | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  const programs = (doc as { programs?: unknown } | null)?.programs;
  if (programs === null || typeof programs !== "object" || Array.isArray(programs)) return null;
  return Object.entries(programs as Record<string, Record<string, unknown>>).map(([name, s]) => ({
    name,
    phase: typeof s?.phase === "string" ? s.phase : "unknown",
    ready: s?.ready === true,
    restarts: typeof s?.restarts === "number" ? s.restarts : 0,
  }));
}

export async function readSuiteStatus(runner: CommandRunner, container: string): Promise<SuiteProgram[] | null> {
  try {
    const res = await runner.run(["docker", "exec", container, "cat", SUITE_STATUS_FILE], { timeoutMs: QUICK_TIMEOUT_MS });
    return res.code === 0 ? parseSuiteStatus(res.stdout) : null;
  } catch {
    return null;
  }
}

/** The programs of `product` this suite runs (a product whose env file is missing is not run, so may have none). */
export function productPrograms(product: string, programs: readonly SuiteProgram[]): SuiteProgram[] {
  const own = SUITE_PROGRAMS[product] ?? [];
  return programs.filter((p) => own.includes(p.name));
}

/** True when `line` is one the supervisor wrote for one of `programs` (`fennec | …`, padded to the widest name). */
export function isProgramLine(line: string, programs: readonly string[]): boolean {
  const bar = line.indexOf(" | ");
  if (bar <= 0) return false;
  return programs.includes(line.slice(0, bar).trimEnd());
}

/** `docker logs` for the suite container; the caller keeps the lines of the programs it wants. */
export function suiteLogsArgv(container: string, opts: { tail: string; since?: string; until?: string; timestamps?: boolean; follow?: boolean }): string[] {
  const argv = ["docker", "logs", "--tail", opts.tail];
  if (opts.since) argv.push("--since", opts.since);
  if (opts.until) argv.push("--until", opts.until);
  if (opts.timestamps) argv.push("--timestamps");
  if (opts.follow) argv.push("--follow");
  argv.push(container);
  return argv;
}

/** The constant program `mergedArgv` runs: the argv is its positional parameters, so nothing is parsed as shell. */
export const MERGE_PROGRAM = 'exec "$@" 2>&1';

/** `argv` with its stderr folded into stdout, in the order the lines were written: the supervisor writes each
 * program's stderr to the container's, and two buffers read apart lose the order. */
export function mergedArgv(argv: readonly string[]): string[] {
  return ["sh", "-c", MERGE_PROGRAM, "sh", ...argv];
}

/** Restarts one program inside the suite, its neighbours untouched. */
export function suiteRestartArgv(container: string, program: string): string[] {
  return ["docker", "exec", container, "node", SUITE_SUPERVISOR, "restart", program];
}

/** One product as the suite runs it: the container and that product's programs, or null when it is not in a suite. */
export interface SuiteProduct {
  container: string;
  programs: SuiteProgram[];
  /** Every program the suite runs, for a report of the whole container. */
  all: SuiteProgram[];
}

export async function suiteProduct(runner: CommandRunner, product: string | null): Promise<SuiteProduct | null> {
  const container = await findSuiteContainer(runner);
  if (container === null) return null;
  const all = await readSuiteStatus(runner, container);
  if (all === null) return { container, programs: [], all: [] };
  return { container, programs: product === null ? all : productPrograms(product, all), all };
}
