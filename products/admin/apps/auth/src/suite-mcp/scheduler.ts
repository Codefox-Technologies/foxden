import { MCP_EVENT_VERSION } from "@codefox/shared/contracts/mcp-events.ts";
import { db } from "@/db/client";
import { recordAdminMcpCall } from "@/modules/mcp-events/service";
import { suiteCallerByKeyId, type SuiteCaller } from "@/modules/mcp-keys/service";
import { claimDueSchedules, closeAbandonedRuns, finishRun } from "@/modules/suite-schedules/service";
import { schedulerDisabled, suiteGatewayDeps } from "./deps";
import { ToolCache } from "./gateway";
import { SCHEDULER_FIRST_TICK_MS, SCHEDULER_TICK_MS, tick, type RunnerPorts } from "./runner";

/**
 * The scheduler, wired: `runner.ts`'s loop over the real database, started
 * once per server process from `instrumentation.ts`. The first scheduler this
 * service has; see `runner.ts` for why it is a loop and why more than one
 * process is safe.
 */

/** The runner's own tool lists, as the route keeps its own: per identity and product, ~60 s. */
const runnerCache = new ToolCache();

export function schedulerPorts(): RunnerPorts<SuiteCaller> {
  return {
    disabled: schedulerDisabled,
    claim: (now, limit) => claimDueSchedules(db, now, limit),
    resolveCaller: (keyId, identityId) => suiteCallerByKeyId(db, keyId, identityId),
    depsFor: (caller, run, observe) => {
      let n = 0;
      return suiteGatewayDeps(caller, { cache: runnerCache, requestId: () => `${run.runId}:${++n}`, observe });
    },
    recordRefusal: (run, code, at) =>
      recordAdminMcpCall(db, {
        v: MCP_EVENT_VERSION,
        app: "management",
        requestId: `${run.runId}:0`,
        keyRef: run.keyId,
        identityRef: run.identityId,
        tool: run.tool,
        status: "refused",
        errorCode: code,
        startedAt: at.toISOString(),
        finishedAt: new Date().toISOString(),
        bytesIn: 0,
        bytesOut: 0,
      }),
    finish: (run, result, finishedAt) => finishRun(db, { runId: run.runId, scheduleId: run.scheduleId, result, finishedAt }),
    closeAbandoned: (olderThan, now) => closeAbandonedRuns(db, olderThan, now),
    now: Date.now,
    log: (line) => console.info(line),
  };
}

const globalForScheduler = globalThis as unknown as { __suiteMcpScheduler?: { stop: () => void } };

/**
 * Start the loop, once per process: a second call (Next dev's hot reload)
 * returns the running one's stop. Ticks never overlap within a process; a
 * tick that throws is logged and the next one tries again.
 */
export function startScheduler(): () => void {
  if (globalForScheduler.__suiteMcpScheduler) return globalForScheduler.__suiteMcpScheduler.stop;
  const ports = schedulerPorts();
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await tick(ports);
    } catch (error) {
      console.warn(`[suite-mcp] scheduler tick failed: ${String(error).slice(0, 200)}`);
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(run, SCHEDULER_FIRST_TICK_MS);
  const timer = setInterval(run, SCHEDULER_TICK_MS);
  first.unref?.();
  timer.unref?.();
  const stop = () => {
    clearTimeout(first);
    clearInterval(timer);
    delete globalForScheduler.__suiteMcpScheduler;
  };
  globalForScheduler.__suiteMcpScheduler = { stop };
  return stop;
}
