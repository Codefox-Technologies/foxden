/** Thin, runner-injected Docker queries. Nothing here decides pass/warn/fail: it fetches facts and turns "the command
 * failed" into an absence (`null`/`[]`) for commands/doctor/facts.ts to interpret. */
import { withTimeout } from "./dns.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { RunnerError, type CommandRunner } from "../ports/runner.ts";

const DEFAULT_TIMEOUT_MS = 5000;

/** `docker --version`, or null if docker is absent or the daemon is wedged. Wrapped in the DNS probe's `withTimeout`
 * so a hung daemon rejects within `timeoutMs` instead of hanging doctor/init forever. */
export async function dockerVersion(runner: CommandRunner, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string | null> {
  const res = await withTimeout(runner.run(["docker", "--version"], { timeoutMs }), timeoutMs).catch(() => null);
  return (res?.code === 0 && res.stdout.trim()) || null;
}

/** `docker --version`, telling "docker is not there" from "the probe did not run". Absent is the shell's 127 ("not
 * found") or a local spawn failure; a timeout, an ssh channel the master refused (255) or any other failure says
 * nothing about docker, so `couldNotRun` is true and the caller must not claim it is missing. */
export async function probeDockerVersion(
  runner: CommandRunner,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ version: string | null; couldNotRun: boolean }> {
  let res;
  try {
    res = await withTimeout(runner.run(["docker", "--version"], { timeoutMs }), timeoutMs);
  } catch (err) {
    return { version: null, couldNotRun: !(err instanceof RunnerError && err.kind === "spawn") };
  }
  const out = res.stdout.trim();
  if (res.code === 0 && out) return { version: out, couldNotRun: false };
  return { version: null, couldNotRun: res.code !== 127 && res.code !== 0 };
}

/** Names of every running container; same bounded-timeout wrapper: a wedged daemon returns `[]` rather than hanging. */
export async function psNames(runner: CommandRunner, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string[]> {
  const res = await withTimeout(runner.run(["docker", "ps", "--format", "{{.Names}}"], { timeoutMs }), timeoutMs).catch(() => null);
  if (res?.code !== 0) return [];
  return res.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** The `com.docker.compose.project` label of the stack installed at `installDir`, or null when nothing from it is up.
 * Membership is decided by `com.docker.compose.project.config_files`: the only label tying a container back to an
 * install dir. Matching on `docker ps` names instead made doctor report a STACK_NAME disagreement with an install that
 * did not exist. `containerNames` is taken only so the call can be skipped when nothing runs. */
export async function composeProjectOf(
  runner: CommandRunner,
  containerNames: readonly string[],
  installDir: string,
): Promise<string | null> {
  if (containerNames.length === 0) return null;
  const res = await runner.run([
    "docker",
    "ps",
    "--format",
    '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.config_files"}}',
  ]);
  if (res.code !== 0) return null;
  const prefix = installDir.replace(/\/+$/, "") + "/";
  for (const line of res.stdout.split("\n")) {
    const [project, configFiles] = line.split("\t");
    if (!project?.trim() || !configFiles) continue;
    if (configFiles.split(",").some((file) => file.trim().startsWith(prefix))) return project.trim();
  }
  return null;
}

/** One row of `docker compose ps --format json`, as compose spells it. */
export interface ComposeService {
  Service: string;
  State: string;
  /** The container name; a fallback for `Service`. */
  Name?: string;
  Health?: string;
  Status?: string;
}

/** Every cell is a string the BOX chose and all four are printed to the operator's terminal. They are identifiers, so
 * an escape is never legitimate: cleaned at the boundary so rows, verdict, `--json` and the support bundle cannot
 * disagree (audit 17 §F5, `term/untrusted.ts`). */
function cleanService(svc: ComposeService): ComposeService {
  const row: ComposeService = { Service: stripEscapes(svc.Service ?? ""), State: stripEscapes(svc.State ?? "") };
  if (svc.Name !== undefined) row.Name = stripEscapes(svc.Name);
  if (svc.Health !== undefined) row.Health = stripEscapes(svc.Health);
  if (svc.Status !== undefined) row.Status = stripEscapes(svc.Status);
  return row;
}

/** `ps --format json` is a JSON array on older compose CLIs and NDJSON on newer ones: array/object parse first,
 * line-by-line fallback. One parser for both shapes, and the one place cells are cleaned: a second, NDJSON-only loop
 * made `support-bundle` report one nameless service, or none, on a fully-running box (audit 18 §15). */
export function parseComposePs(stdout: string): ComposeService[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return (Array.isArray(parsed) ? (parsed as ComposeService[]) : [parsed as ComposeService]).map(cleanService);
  } catch {
    // A malformed line (compose killed mid-write) threw a raw SyntaxError at the operator; skip it and count the rest.
    const rows: ComposeService[] = [];
    for (const line of trimmed.split("\n").map((l) => l.trim()).filter(Boolean)) {
      try {
        rows.push(cleanService(JSON.parse(line) as ComposeService));
      } catch {
        // skip the line that is not JSON
      }
    }
    return rows;
  }
}

export interface ComposeServiceState {
  name: string;
  state: string;
}

/** `docker compose --project-directory <installDir> -f ... ps --format json`, one row per service; `[]` on any failure. */
export async function composePs(
  runner: CommandRunner,
  installDir: string,
  files: readonly string[],
  profiles: readonly string[],
): Promise<ComposeServiceState[]> {
  const argv = ["docker", "compose", "--project-directory", installDir];
  for (const file of files) argv.push("-f", `${installDir}/${file}`);
  argv.push("ps", "--format", "json");
  const env = { COMPOSE_PROFILES: profiles.join(",") };
  const res = await runner.run(argv, { env });
  if (res.code !== 0) return [];
  return parseComposePs(res.stdout).map((row) => ({ name: row.Service || row.Name || "", state: row.State }));
}
