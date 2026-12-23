import { MCP_EVENT_VERSION } from "@codefox/shared/contracts/mcp-events.ts";
import { runEvery } from "@codefox/shared/jobs/every.ts";
import { db } from "@/db/client";
import { recordAdminMcpCall } from "@/modules/mcp-events/service";
import { suiteCallerByKeyId, type SuiteCaller } from "@/modules/mcp-keys/service";
import { claimDueSchedules, closeAbandonedRuns, finishRun } from "@/modules/suite-schedules/service";
import { schedulerDisabled, suiteGatewayDeps } from "./deps";
import { ToolCache } from "./listing";
import { SCHEDULER_FIRST_TICK_MS, SCHEDULER_TICK_MS, tick, type RunnerPorts } from "./runner";

/** One loop per server process; `runner.ts` says why more than one is safe. */

const runnerCache = new ToolCache();

export function schedulerPorts(): RunnerPorts<SuiteCaller> {
  return {
    disabled: schedulerDisabled,
    claim: (now, limit) => claimDueSchedules(db, now, limit),
    resolveCaller: (keyId, identityId) => suiteCallerByKeyId(db, keyId, identityId),
    depsFor: (caller, run, observe) => {
      let n = 0;
      return suiteGatewayDeps(caller, { cache: runnerCache, requestId: () => `${run.runId}:${++n}`, observe, scheduled: true, assistant: true });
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
 * A second call (a hot reload) returns the running one's stop. Ticks never overlap within a process; a tick
 * that throws is logged and the next one tries again.
 */
export function startScheduler(): () => void {
  if (globalForScheduler.__suiteMcpScheduler) return globalForScheduler.__suiteMcpScheduler.stop;
  const ports = schedulerPorts();
  const loop = runEvery(() => tick(ports), { everyMs: SCHEDULER_TICK_MS, unref: true, onError: (error) => console.warn(`[suite-mcp] scheduler tick failed: ${String(error).slice(0, 200)}`) });
  const first = setTimeout(() => void loop.runNow(), SCHEDULER_FIRST_TICK_MS);
  first.unref?.();
  const stop = () => {
    clearTimeout(first);
    void loop.stop();
    delete globalForScheduler.__suiteMcpScheduler;
  };
  globalForScheduler.__suiteMcpScheduler = { stop };
  return stop;
}
