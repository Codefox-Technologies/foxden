import { CONTENT_TOOLS, CONTENT_WITHHELD_SUMMARY, pausesJob, summarizeResult } from "./schedule";
import { invokeScheduled } from "./schedule-tools";
import type { CallRecord, GatewayDeps } from "./types";

/**
 * Pure, over ports that `scheduler.ts` wires. A loop in each server process, not a route a cron hits, which
 * needs a secret and somebody to install it. Safe with any number of processes: due rows are claimed `FOR
 * UPDATE SKIP LOCKED` and their next run moved on in that transaction, before anything runs. A process that
 * dies mid-run leaves a run row to close, never a rerun.
 */

/** A schedule's resolution is a minute; this is half of one. */
export const SCHEDULER_TICK_MS = 30_000;
/** So a job that fell due while Admin was down runs soon. */
export const SCHEDULER_FIRST_TICK_MS = 5_000;
/** A claimed job is committed to run, so this stays small. */
const SCHEDULER_BATCH = 10;
/** Per process: the box is shared with every other product. */
const SCHEDULER_CONCURRENCY = 3;
/** Longer than a full tick can take: ten claimed runs, three at a time, at a script's longest 140 s (560 s). */
export const ABANDONED_RUN_MS = 10 * 60_000;

interface ClaimedRunLike {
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
  /** Set when the run found the access gone. */
  pauseCode: string | null;
}

type CallerCheck<C> = { ok: true; caller: C } | { ok: false; code: string };

export interface RunnerPorts<C = unknown> {
  /** Read every tick. */
  disabled(): boolean;
  claim(now: Date, limit: number): Promise<ClaimedRunLike[]>;
  /** Read live by the job's key: key not revoked, identity and org active. */
  resolveCaller(keyId: string, identityId: string): Promise<CallerCheck<C>>;
  depsFor(caller: C, run: ClaimedRunLike, observe: (record: CallRecord) => void): GatewayDeps;
  /** For a run refused before any call was made. */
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
 * A call the script handled (`|| true`) is not the job's failure. Of a script that failed, any control-plane
 * refusal makes it refused. The first refusal that means the access is gone (`pausesJob`) pauses the job
 * either way.
 */
function summarizeRun(result: unknown, records: readonly CallRecord[]): RunResult {
  const failed = (result as { isError?: unknown } | null)?.isError === true;
  const bad = failed ? records.filter((rec) => rec.outcome !== "succeeded") : [];
  const outcome: RunResult["outcome"] = !failed ? "succeeded" : bad.some((rec) => rec.outcome === "refused") ? "refused" : "failed";
  const pausing = records.find((rec) => pausesJob(rec.outcome, rec.errorCode));
  return {
    outcome,
    errorCode: bad[0]?.errorCode ?? (outcome === "succeeded" ? null : "tool_error"),
    bytesIn: records.reduce((n, rec) => n + rec.bytesIn, 0),
    bytesOut: records.reduce((n, rec) => n + rec.bytesOut, 0),
    summary: records.some((rec) => CONTENT_TOOLS.has(rec.tool)) ? CONTENT_WITHHELD_SUMMARY : summarizeResult(result),
    pauseCode: pausing ? (pausing.errorCode ?? pausing.outcome) : null,
  };
}

/** Never throws. `tick` stores the result. */
async function runClaimed<C>(run: ClaimedRunLike, ports: RunnerPorts<C>): Promise<RunResult> {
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
    return summarizeRun(result, records);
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
 * With the kill switch on it does nothing at all, so a job is neither claimed nor advanced and runs once when
 * the switch is lifted. Returns how many runs it claimed.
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
