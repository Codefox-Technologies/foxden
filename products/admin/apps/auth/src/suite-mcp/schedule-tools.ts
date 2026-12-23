import { newHandleBudget } from "./file-handles";
import { SHELL_TOOL_NAME } from "./gateway-tools";
import { goneAnswer } from "./gone";
import { toolError } from "./results";
import {
  describeSchedule,
  MAX_ARGUMENTS_BYTES,
  MAX_LABEL_CHARS,
  MAX_SCHEDULES_PER_IDENTITY,
  nextRunAt,
  NOT_SCHEDULABLE,
  parseSchedule,
  unschedulable,
} from "./schedule";
import { runShell } from "./shell/session";
import { bothFilters, readStoredFilter, storedFilter } from "./toolsets";
import type { GatewayDeps } from "./types";

/** An old job holds a tool's name and runs nothing. */
const notAScript = (tool: string): string =>
  `${goneAnswer(tool) ?? `A job no longer calls ${tool} by itself.`} A scheduled job is a script now, so this one does nothing: ` +
  "add its script with foxden schedule add, in foxden_shell, and cancel this one.";

/** The same path a live script takes, so the person's access is read again now and every call is recorded. */
export async function invokeScheduled(tool: string, args: Record<string, unknown>, deps: GatewayDeps): Promise<unknown> {
  if (tool !== SHELL_TOOL_NAME) return toolError(notAScript(tool));
  // The connection it was scheduled from was narrowed, and so is the job; its key's own limits hold as they are now.
  const filter = args.narrowed === undefined ? null : readStoredFilter(args.narrowed);
  if (args.narrowed !== undefined && !filter) return toolError("This job's apps could not be read, so it did not run. Schedule it again.");
  const run: GatewayDeps = {
    ...deps,
    scheduledRun: args.repeats === true ? "repeats" : "once",
    handleBudget: deps.handleBudget ?? newHandleBudget(),
    ...(filter ? { filter: bothFilters(filter, deps.filter) } : {}),
  };
  return runShell({ script: args.script }, run, deps.now ?? Date.now);
}

export async function scheduleScript(
  args: { script: string; runAt?: unknown; repeat?: unknown; label?: unknown },
  deps: GatewayDeps,
  now: () => number,
): Promise<unknown> {
  const store = deps.schedules;
  if (!store) return toolError("Scheduling is not available on this connection.");
  if (store.disabled) {
    return toolError(
      "Scheduled calls are switched off on this Codefox deployment (an operator's switch). Nothing was scheduled; " +
        "your existing jobs are kept and can still be listed and cancelled.",
    );
  }
  if (!args.script.trim()) return toolError("Give the script to run, as one argument or on stdin. Nothing was scheduled.");
  // Named as a command (`find_person_data`, `find-person-data`) or whole. The run refuses it too, however it is
  // spelled.
  const words = new Set(args.script.replace(/-/g, "_").match(/[A-Za-z0-9_]+/g) ?? []);
  for (const tool of NOT_SCHEDULABLE.keys()) {
    if (words.has(tool) || words.has(tool.slice(tool.indexOf("_") + 1))) return toolError(`${unschedulable(tool)!} Nothing was scheduled.`);
  }
  const label = typeof args.label === "string" && args.label.trim() ? args.label.trim().slice(0, MAX_LABEL_CHARS) : null;
  const at = now();
  const parsed = parseSchedule({ runAt: args.runAt, repeat: args.repeat }, at);
  if (!parsed.ok) return toolError(`${parsed.message} Nothing was scheduled.`);
  const next = nextRunAt(parsed.value, at, null);
  if (next === null) return toolError("That schedule never runs.");
  const stored = {
    script: args.script,
    ...(parsed.value.kind === "once" ? {} : { repeats: true }),
    ...(deps.filter ? { narrowed: storedFilter(deps.filter) } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(stored)) > MAX_ARGUMENTS_BYTES) return toolError(`That script is too large to schedule (at most ${MAX_ARGUMENTS_BYTES / 1024} KiB).`);
  const created = await store.create({ tool: SHELL_TOOL_NAME, arguments: stored, label, schedule: parsed.value, nextRunAt: new Date(next) });
  if (!created.ok) {
    return toolError(
      `You already hold ${MAX_SCHEDULES_PER_IDENTITY} active or paused scheduled calls, the most one person may. ` +
        "Cancel one you no longer need (foxden schedule, then foxden schedule cancel <id>) and try again.",
    );
  }
  const job = created.job;
  return {
    content: [
      {
        type: "text",
        text:
          `Scheduled ${describeSchedule(parsed.value)} as ${job.id}. First run: ${job.nextRunAt}. ` +
          "It runs as you, with the access you hold at that time; if that access is gone the run is refused and " +
          "the job pauses. foxden schedule shows how the last run went; foxden schedule cancel, pause or resume <id> changes it.",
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
        const old = j.tool === SHELL_TOOL_NAME ? "" : `. ${notAScript(j.tool)}`;
        return `- ${j.id} ${j.tool}${j.label ? ` "${j.label}"` : ""}: ${j.schedule}, ${j.status}${paused}, ${next}, ${last}${old}`;
      })
    : ["You have no scheduled calls."];
  if (store.disabled) lines.push("Scheduled calls are switched off on this deployment right now; nothing runs until an operator turns them back on.");
  return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: { jobs } };
}

export async function cancelScheduledTool(args: Record<string, unknown>, deps: GatewayDeps): Promise<unknown> {
  const store = deps.schedules;
  if (!store) return toolError("Scheduling is not available on this connection.");
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (!id) return toolError("Give the job's id; foxden schedule lists yours.");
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
