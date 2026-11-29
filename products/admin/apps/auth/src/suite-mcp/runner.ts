import { BATCH_TOOL_NAME, invokeScheduled, type CallRecord, type GatewayDeps } from "./gateway";
import { pausesJob, summarizeResult } from "./schedule";

/**
 * The scheduler's loop, pure: what one tick does and what one run does, over
 * ports (`scheduler.ts` wires them to the database). No db, no env, no timers.
 *
 * **Why an in-process loop and not a cron-hit route.** Admin has no worker
 * process and no cron on its box; a route a cron hits needs both a secret and
 * an operator to install the cron, and does nothing until they do. A loop
 * started once per server process (`instrumentation.ts`) needs neither, and
 * the claim makes it safe with any number of processes: due rows are taken
 * `FOR UPDATE SKIP LOCKED` and their next run is moved on in the same
 * transaction, before anything runs. Two processes never run one occurrence
 * twice; a restart loses nothing (a job missed while down is due, and runs
 * once); a process that dies mid-run leaves a run row to close, never a rerun.
 */

/** How often a process looks for due jobs. A schedule's resolution is a minute; this is half of one. */
export const SCHEDULER_TICK_MS = 30_000;
/** The first look after a start, so a job that fell due while Admin was down runs soon. */
export const SCHEDULER_FIRST_TICK_MS = 5_000;
/** Jobs claimed per tick, per process. A claimed job is committed to run, so this stays small. */
export const SCHEDULER_BATCH = 10;
/**
 * Runs in flight at once, per process. Each is one person's call (or a batch,
 * itself 5 wide), and the box is shared with every other product.
 */
export const SCHEDULER_CONCURRENCY = 3;
/**
 * A run still open after this was left by a process that died: longer than any
 * run can take (a batch's 90 s start deadline plus a 55 s call, or one 55 s
 * call; uploads cannot be scheduled).
 */
export const ABANDONED_RUN_MS = 10 * 60_000;

export interface ClaimedRunLike {
  runId: string;
  scheduleId: string;
  identityId: string;
  keyId: string;
  tool: string;
  arguments: Record<string, unknown>;
  dueAt: Date;
}

export interface RunResult {
  outcome: "succeeded" | "failed" | "refused";
  errorCode: string | null;
  bytesIn: number;
  bytesOut: number;
  summary: string | null;
  /** Set when the run found the access gone: the code the job pauses with. */
  pauseCode: string | null;
}

export type CallerCheck<C> = { ok: true; caller: C } | { ok: false; code: string };

export interface RunnerPorts<C = unknown> {
  /** The kill switch, read every tick. */
  disabled(): boolean;
  claim(now: Date, limit: number): Promise<ClaimedRunLike[]>;
  /** The creator, read live by the job's key: key not revoked, identity and org active. */
  resolveCaller(keyId: string, identityId: string): Promise<CallerCheck<C>>;
  /** Gateway deps acting as `caller`, recording each call; `observe` sees every record. */
  depsFor(caller: C, run: ClaimedRunLike, observe: (record: CallRecord) => void): GatewayDeps;
  /** The audit row for a run refused before any call was made. */
  recordRefusal(run: ClaimedRunLike, code: string, at: Date): Promise<void>;
  finish(run: ClaimedRunLike, result: RunResult, finishedAt: Date): Promise<void>;
  closeAbandoned(olderThan: Date, now: Date): Promise<number>;
  now(): number;
  log(line: string): void;
}

const CALLER_REFUSALS: Record<string, string> = {
  key_revoked: "Not run: the connection this job was scheduled through has been revoked.",
  identity_suspended: "Not run: your Codefox account is suspended.",
  org_suspended: "Not run: your organization is suspended in Codefox.",
};

/**
 * One run's outcome from what the gateway returned and the call records it
 * made. Every call succeeded: succeeded. Any control-plane refusal: refused.
 * Otherwise failed. The first refusal that means the access is gone
 * (`pausesJob`) pauses the job.
 */
export function summarizeRun(tool: string, result: unknown, records: readonly CallRecord[]): RunResult {
  const r = result as { isError?: unknown; structuredContent?: { failed?: unknown } } | null;
  const resultFailed =
    r?.isError === true || (tool === BATCH_TOOL_NAME && typeof r?.structuredContent?.failed === "number" && r.structuredContent.failed > 0);
  const bad = records.filter((rec) => rec.outcome !== "succeeded");
  const outcome: RunResult["outcome"] = bad.some((rec) => rec.outcome === "refused")
    ? "refused"
    : bad.length > 0 || resultFailed
      ? "failed"
      : "succeeded";
  const pausing = records.find((rec) => pausesJob(rec.outcome, rec.errorCode));
  return {
    outcome,
    errorCode: bad[0]?.errorCode ?? (outcome === "succeeded" ? null : "tool_error"),
    bytesIn: records.reduce((n, rec) => n + rec.bytesIn, 0),
    bytesOut: records.reduce((n, rec) => n + rec.bytesOut, 0),
    summary: summarizeResult(result),
    pauseCode: pausing ? (pausing.errorCode ?? pausing.outcome) : null,
  };
}

/** One claimed run, start to finish, except storing the result (`tick` does). Never throws. */
export async function runClaimed<C>(run: ClaimedRunLike, ports: RunnerPorts<C>): Promise<RunResult> {
  const startedAt = new Date(ports.now());
  let who: CallerCheck<C>;
  try {
    who = await ports.resolveCaller(run.keyId, run.identityId);
  } catch {
    // Not a refusal: we could not tell. The job keeps its schedule.
    return { outcome: "failed", errorCode: "access_check_failed", bytesIn: 0, bytesOut: 0, summary: null, pauseCode: null };
  }
  if (!who.ok) {
    await ports.recordRefusal(run, who.code, startedAt).catch(() => {});
    return {
      outcome: "refused",
      errorCode: who.code,
      bytesIn: 0,
      bytesOut: 0,
      summary: CALLER_REFUSALS[who.code] ?? `Not run: ${who.code}.`,
      pauseCode: who.code,
    };
  }
  const records: CallRecord[] = [];
  try {
    const deps = ports.depsFor(who.caller, run, (record) => records.push(record));
    const result = await invokeScheduled(run.tool, run.arguments, deps);
    return summarizeRun(run.tool, result, records);
  } catch (error) {
    ports.log(`[suite-mcp] scheduled run=${run.runId} job=${run.scheduleId} threw: ${String(error).slice(0, 200)}`);
    return {
      outcome: "failed",
      errorCode: "runner_error",
      bytesIn: records.reduce((n, rec) => n + rec.bytesIn, 0),
      bytesOut: records.reduce((n, rec) => n + rec.bytesOut, 0),
      summary: null,
      pauseCode: null,
    };
  }
}

/**
 * One tick: close abandoned runs, claim what is due, run it
 * `SCHEDULER_CONCURRENCY` at a time, store each result. Returns how many runs
 * it claimed. With the kill switch on it does nothing at all, so a job is
 * neither claimed nor advanced and runs once when the switch is lifted.
 */
export async function tick<C>(ports: RunnerPorts<C>): Promise<number> {
  if (ports.disabled()) return 0;
  const now = ports.now();
  await ports.closeAbandoned(new Date(now - ABANDONED_RUN_MS), new Date(now)).catch((error) => {
    ports.log(`[suite-mcp] scheduler could not close abandoned runs: ${String(error).slice(0, 200)}`);
  });
  const claimed = await ports.claim(new Date(now), SCHEDULER_BATCH);
  let next = 0;
  const worker = async () => {
    while (next < claimed.length) {
      const run = claimed[next++]!;
      const result = await runClaimed(run, ports);
      ports.log(
        `[suite-mcp] scheduled run=${run.runId} job=${run.scheduleId} identity=${run.identityId} tool=${run.tool} ` +
          `outcome=${result.outcome} code=${result.errorCode ?? "-"}${result.pauseCode ? " paused" : ""}`,
      );
      await ports.finish(run, result, new Date(ports.now())).catch((error) => {
        ports.log(`[suite-mcp] scheduled run=${run.runId} could not be stored: ${String(error).slice(0, 200)}`);
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(SCHEDULER_CONCURRENCY, claimed.length) }, worker));
  return claimed.length;
}
