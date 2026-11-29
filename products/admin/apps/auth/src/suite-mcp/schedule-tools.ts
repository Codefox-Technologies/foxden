import { unknownToolMessage } from "@codefox/shared/mcp/contract.ts";
import { fileBytesRefusal, readsFileBytes } from "./body";
import { batchRefusal, byteLen, callTool, fileTool, notOnThisConnection, runBatch } from "./call";
import { FILE_TOOL_NAMES, fileScheduleRefusal, newHandleBudget } from "./files";
import { BATCH_MAX, BATCH_TOOL_NAME, listsFileTool } from "./gateway-tools";
import { isGatewayOwnedName, resolveLegacyGatewayName } from "./legacy-names";
import { listFailureExplanation, listUpstream, skipExplanation } from "./listing";
import { routeName } from "./names";
import { asArgs, toolError } from "./results";
import {
  describeSchedule,
  MAX_ARGUMENTS_BYTES,
  MAX_LABEL_CHARS,
  MAX_SCHEDULES_PER_IDENTITY,
  nextRunAt,
  parseSchedule,
} from "./schedule";
import { filterAllowsTool } from "./toolsets";
import type { GatewayDeps, Reach } from "./types";

/**
 * The scheduling tools (`foxden_schedule`, `foxden_list_scheduled`, `foxden_cancel_scheduled`) and
 * the runner's entry (`invokeScheduled`), over `schedule.ts` and the route's `ScheduleStore`.
 */

/**
 * A scheduled job's call, at run time: the same path a live `tools/call`
 * takes, so the person's access is re-read now (reach, directives, the
 * issuance floor in the minted token) and every call is recorded through
 * `onCall`. A batch runs as `foxden_batch` does; any other gateway tool is
 * refused, which `foxden_schedule` already refuses to store.
 */
export async function invokeScheduled(
  rawName: string,
  args: Record<string, unknown>,
  deps: GatewayDeps,
): Promise<unknown> {
  // A job stored before the rename holds the old `codefox_*` spelling: it runs the same tool.
  const name = resolveLegacyGatewayName(rawName);
  const now = deps.now ?? Date.now;
  // A scheduled run keeps no file a product returns (`scheduledRun`, `callTool`).
  const run: GatewayDeps = { ...deps, scheduledRun: true, handleBudget: deps.handleBudget ?? newHandleBudget() };
  if (name === BATCH_TOOL_NAME) return runBatch(args, run, now);
  if (FILE_TOOL_NAMES.has(name) && !fileScheduleRefusal(name, args)) return fileTool(name, args, run, now);
  if (isGatewayOwnedName(name)) return toolError(`${name} cannot run on a schedule.`);
  return callTool(name, args, run, now);
}

/** Why a tool (with these arguments, on a schedule that `repeats` or runs once) can never be scheduled, or null when it may. */
export function scheduleTargetRefusal(tool: unknown, args: unknown, repeats = false): string | null {
  if (typeof tool !== "string" || !tool) return "foxden_schedule needs tool: a tool name from this server's list.";
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
    return "arguments must be an object.";
  }
  if (byteLen(args ?? {}) > MAX_ARGUMENTS_BYTES) {
    return `arguments are too large to schedule (at most ${MAX_ARGUMENTS_BYTES / 1024} KiB).`;
  }
  if (tool === BATCH_TOOL_NAME) {
    const calls = (args as { calls?: unknown } | undefined)?.calls;
    if (!Array.isArray(calls) || calls.length === 0) return "A scheduled foxden_batch needs arguments.calls, at least one.";
    if (calls.length > BATCH_MAX) return `foxden_batch runs at most ${BATCH_MAX} calls.`;
    for (const call of calls) {
      const refusal = batchRefusal(call);
      if (refusal) return refusal;
    }
    return null;
  }
  if (FILE_TOOL_NAMES.has(tool)) return fileScheduleRefusal(tool, args, repeats);
  if (isGatewayOwnedName(tool)) return `${tool} cannot be scheduled; only product tools, foxden_batch and the file tools that store or delete can.`;
  if (readsFileBytes(tool, args)) return fileBytesRefusal(tool, "be scheduled");
  return null;
}

/**
 * Whether this person can call `name` right now: its product is reachable for
 * them and lists the tool. Checked at scheduling so a typo or a missing grant
 * is said now, not discovered by a job failing every morning. Null when fine.
 */
async function targetUnavailable(name: string, deps: GatewayDeps, reach: Reach, now: number): Promise<string | null> {
  if (FILE_TOOL_NAMES.has(name)) {
    if (!listsFileTool(deps, name)) return notOnThisConnection(name, deps.filter);
    return deps.files ? null : `${name}: Foxden files are not available on this connection.`;
  }
  const route = routeName(name);
  if (!route) return unknownToolMessage(name);
  if (!filterAllowsTool(deps.filter, route.product.prefix, route.tool)) return notOnThisConnection(name, deps.filter);
  if (route.product.app === "management") {
    if (!reach.admin) return "Admin's tools need a Foxden Admin (management) grant, which this account does not hold.";
    const tools = await reach.admin.list().catch(() => null);
    if (!tools) return "Admin's tools could not be listed just now, so this could not be checked. Try again shortly.";
    return tools.some((t) => t.name === route.tool) ? null : unknownToolMessage(name);
  }
  const upstream = reach.upstreams.find((u) => u.app === route.product.app);
  if (!upstream) {
    const skip = reach.skipped.find((s) => s.app === route.product.app);
    return skip ? skipExplanation(skip) : unknownToolMessage(name);
  }
  const listed = await listUpstream(upstream, deps, now);
  if (!listed.ok) return `${listFailureExplanation(route.product.app, listed.outcome)} Nothing was scheduled.`;
  return listed.tools.some((t) => t.name === route.tool) ? null : unknownToolMessage(name);
}

export async function scheduleTool(args: Record<string, unknown>, deps: GatewayDeps, now: () => number): Promise<unknown> {
  const store = deps.schedules;
  if (!store) return toolError("Scheduling is not available on this connection.");
  if (store.disabled) {
    return toolError(
      "Scheduled calls are switched off on this Codefox deployment (an operator's switch). Nothing was scheduled; " +
        "your existing jobs are kept and can still be listed and cancelled.",
    );
  }
  // A repeat is any `repeat` given, as `parseSchedule` reads it; a file tool that stores may not take one.
  // A target named in the old spelling (a model with a cached tool list) is normalized here, so the
  // job stores, and later runs under, its `foxden_*` name.
  const tool = resolveLegacyGatewayName(typeof args.tool === "string" ? args.tool : "");
  const refusal = scheduleTargetRefusal(tool, args.arguments, args.repeat !== undefined && args.repeat !== null);
  if (refusal) return toolError(refusal);
  const callArgs = asArgs(args.arguments);

  let label: string | null = null;
  if (args.label !== undefined) {
    if (typeof args.label !== "string" || !args.label.trim()) return toolError("label must be a non-empty string.");
    label = args.label.trim().slice(0, MAX_LABEL_CHARS);
  }

  const at = now();
  const parsed = parseSchedule({ runAt: args.runAt, repeat: args.repeat }, at);
  if (!parsed.ok) return toolError(parsed.message);

  const reach = await deps.reach();
  const targets =
    tool === BATCH_TOOL_NAME ? (callArgs.calls as Array<{ tool: string }>).map((c) => c.tool) : [tool];
  for (const target of [...new Set(targets)]) {
    const unavailable = await targetUnavailable(target, deps, reach, at);
    if (unavailable) return toolError(unavailable);
  }

  const next = nextRunAt(parsed.value, at, null);
  if (next === null) return toolError("That schedule never runs.");
  const created = await store.create({ tool, arguments: callArgs, label, schedule: parsed.value, nextRunAt: new Date(next) });
  if (!created.ok) {
    return toolError(
      `You already hold ${MAX_SCHEDULES_PER_IDENTITY} active or paused scheduled calls, the most one person may. ` +
        "Cancel one you no longer need (foxden_list_scheduled, then foxden_cancel_scheduled) and try again.",
    );
  }
  const job = created.job;
  return {
    content: [
      {
        type: "text",
        text:
          `Scheduled ${tool} ${describeSchedule(parsed.value)} as ${job.id}. First run: ${job.nextRunAt}. ` +
          "It runs as you, with the access you hold at that time; if that access is gone the run is refused and " +
          "the job pauses. Each run is recorded; foxden_list_scheduled shows how the last one went, and " +
          "foxden_cancel_scheduled cancels or pauses it.",
      },
    ],
    structuredContent: { job },
  };
}

export async function listScheduledTool(deps: GatewayDeps): Promise<unknown> {
  const store = deps.schedules;
  if (!store) return toolError("Scheduling is not available on this connection.");
  const jobs = await store.list();
  const lines = jobs.length
    ? jobs.map((j) => {
        const last = j.lastOutcome ? `last run ${j.lastOutcome}${j.lastErrorCode ? ` (${j.lastErrorCode})` : ""}` : "not run yet";
        const next = j.nextRunAt ? `next ${j.nextRunAt}` : "no next run";
        const paused = j.status === "paused" && j.pausedReason ? `, paused: ${j.pausedReason}` : "";
        return `- ${j.id} ${j.tool}${j.label ? ` "${j.label}"` : ""}: ${j.schedule}, ${j.status}${paused}, ${next}, ${last}`;
      })
    : ["You have no scheduled calls."];
  if (store.disabled) lines.push("Scheduled calls are switched off on this deployment right now; nothing runs until an operator turns them back on.");
  return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: { jobs } };
}

export async function cancelScheduledTool(args: Record<string, unknown>, deps: GatewayDeps): Promise<unknown> {
  const store = deps.schedules;
  if (!store) return toolError("Scheduling is not available on this connection.");
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (!id) return toolError("foxden_cancel_scheduled needs id: a job id from foxden_list_scheduled.");
  const action = args.action === undefined ? "cancel" : args.action;
  if (action !== "cancel" && action !== "pause" && action !== "resume") {
    return toolError("action must be cancel, pause or resume.");
  }
  const done = await store.setStatus(id, action);
  if (!done.ok) {
    if (done.code === "not_found") return toolError(`None of your scheduled calls has the id ${id.slice(0, 40)}.`);
    const from = action === "resume" ? "paused" : action === "pause" ? "active" : "active or paused";
    return toolError(`That job is ${done.status}; ${action} applies only to a job that is ${from}.`);
  }
  const verb = action === "cancel" ? "Cancelled" : action === "pause" ? "Paused" : "Resumed";
  const tail = action === "resume" ? ` Next run: ${done.job.nextRunAt}.` : "";
  return {
    content: [{ type: "text", text: `${verb} ${done.job.id} (${done.job.tool}).${tail}` }],
    structuredContent: { job: done.job },
  };
}
