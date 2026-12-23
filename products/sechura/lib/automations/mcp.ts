import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { ApiError } from "@/lib/api/errors";
import { apiRead } from "@/lib/api/operations";
import { issuesText } from "@/lib/api/schemas";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { getRun, listRuns } from "./engine/runs";

/**
 * Exactly the visibility of lib/automations/engine/runs.ts. Publishing and steering go through
 * propose_changes and the app.
 */
const id = z.string().uuid();
export const ListRunsInput = z.object({
  automation: id.optional().describe("Only this automation's runs (its id)."),
  record: id.optional().describe("Only runs triggered by this record (its id)."),
  limit: z.number().int().min(1).max(200).optional().describe("Maximum number of runs to return."),
}).strict();
export const GetRunInput = z.object({ run: id.describe("The run's id.") }).strict();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return r.data;
}

export async function listRunsOp(actor: Actor, raw: unknown) {
  const p = parse(ListRunsInput, raw);
  return apiRead(async (tx) => ({ runs: await listRuns(tx, actor, { automationId: p.automation, recordId: p.record, limit: p.limit }) }));
}

export async function getRunOp(actor: Actor, raw: unknown) {
  const p = parse(GetRunInput, raw);
  return apiRead((tx) => getRun(tx, actor, p.run));
}

export const AUTOMATION_TOOLS: WorkToolset = [
  tool({
    name: "list_automation_runs", title: "List automation runs", scope: "read",
    description: "Recent automation runs on records this credential can read, newest first: automation, version, state " +
      "(running / waiting / succeeded / failed / cancelled), trigger and error. Filter by automation or record id.",
  }, ListRunsInput, listRunsOp),
  tool({
    name: "get_automation_run", title: "Get automation run", scope: "read",
    description: "One automation run with its nodes (each step's state, output and effect). Records a step touched that this " +
      "credential can't read are left out.",
  }, GetRunInput, getRunOp),
];
