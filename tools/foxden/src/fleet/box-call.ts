/**
 * One box, one product, one `foxden` call: argv through the runner, never a
 * shell string, and the answer read back from `--json` (issue #734: the fleet
 * layer does not fork the per-box logic, it drives the client binary).
 */
import type { CommandRunner, RunResult } from "../ports/runner.ts";
import { RunnerError } from "../ports/runner.ts";
import type { Box } from "./registry.ts";

/** An update pulls images and waits on a health gate; the sidecar's own cap is 720 polls × 5s. */
export const UPDATE_TIMEOUT_MS = 60 * 60_000;
export const STATUS_TIMEOUT_MS = 2 * 60_000;

export interface BoxAnswer {
  /** The exit code, or null when the binary could not run at all. */
  code: number | null;
  /** The last JSON document on stdout, or null when there was none. */
  doc: Record<string, unknown> | null;
  /** Why `doc` is null, in one line. */
  error: string | null;
}

export function boxArgv(foxdenBin: string, box: Box, product: string, command: string[]): string[] {
  const argv = [foxdenBin, "--host", box.host];
  if (box.identity) argv.push("--identity", box.identity);
  argv.push("--product", product, ...command, "--json");
  return argv;
}

/** The last non-empty stdout line that parses as an object: `--json` is one document, but a
 * proxied refusal may leave prose above it. */
export function lastJsonDoc(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed: unknown = JSON.parse(lines[i]!);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // not this line
    }
  }
  return null;
}

async function call(runner: CommandRunner, argv: string[], timeoutMs: number): Promise<BoxAnswer> {
  let result: RunResult;
  try {
    result = await runner.run(argv, { timeoutMs });
  } catch (err) {
    const message = err instanceof RunnerError ? `${err.kind}: ${err.message}` : err instanceof Error ? err.message : String(err);
    return { code: null, doc: null, error: message };
  }
  const doc = lastJsonDoc(result.stdout);
  if (doc === null) {
    const tail = result.stderr.trim().split("\n").filter((l) => l !== "").slice(-1)[0] ?? "";
    return { code: result.code, doc: null, error: `no JSON document on stdout (exit ${result.code})${tail ? `: ${tail}` : ""}` };
  }
  return { code: result.code, doc, error: null };
}

export function updateBox(runner: CommandRunner, foxdenBin: string, box: Box, product: string, tag: string): Promise<BoxAnswer> {
  return call(runner, boxArgv(foxdenBin, box, product, ["update", "--tag", tag, "--yes"]), UPDATE_TIMEOUT_MS);
}

export function statusBox(runner: CommandRunner, foxdenBin: string, box: Box, product: string): Promise<BoxAnswer> {
  return call(runner, boxArgv(foxdenBin, box, product, ["status"]), STATUS_TIMEOUT_MS);
}

export interface BoxHealth {
  installed: boolean;
  version: string | null;
  services: number;
  unhealthy: number;
  backupAgeH: number | null;
  /** Prose when the box could not be read; the fields above are then zero/null. */
  error: string | null;
}

/** Folds a `foxden status --json` document into the per-box row `fleet status` and the canary check share. */
export function healthFrom(answer: BoxAnswer): BoxHealth {
  const empty: BoxHealth = { installed: false, version: null, services: 0, unhealthy: 0, backupAgeH: null, error: null };
  if (answer.doc === null) return { ...empty, error: answer.error };
  const doc = answer.doc;
  if (doc.ok === false) {
    // `status` refuses with `installed: false` (exit 3) when nothing is there, a state, not an unreadable box.
    if (doc.installed === false) return empty;
    return { ...empty, installed: true, error: typeof doc.error === "string" ? doc.error.split("\n")[0]! : "refused" };
  }
  const services = Array.isArray(doc.services) ? (doc.services as Array<Record<string, unknown>>) : [];
  const version = doc.version && typeof doc.version === "object" ? (doc.version as Record<string, unknown>) : {};
  const served = typeof version.served === "string" ? version.served : typeof version.pinned === "string" ? version.pinned : null;
  const backup = doc.backup && typeof doc.backup === "object" ? (doc.backup as Record<string, unknown>) : {};
  const ageH = typeof backup.ageHours === "number" ? backup.ageHours : null;
  return {
    installed: doc.installed !== false,
    version: served,
    services: services.length,
    unhealthy: services.filter((s) => s.state !== "running" || (s.health !== null && s.health !== undefined && s.health !== "healthy")).length,
    backupAgeH: ageH,
    error: null,
  };
}
