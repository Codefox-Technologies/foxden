import { sql } from "drizzle-orm";
import { rows, withReadSnapshot } from "@/lib/db/tx";
import type { InterpreterSupport, LiveRun, LiveRunQuery } from "@/lib/ops/fence/predeploy";
import { INTERPRETER_VERSION } from "./plan";

/**
 * The run engine's half of the pre-deploy check: every live run with the interpreter version it started
 * on, and what this build can continue.
 */
export const engineRunQuery: LiveRunQuery = {
  liveRuns: () => withReadSnapshot((tx) => rows<LiveRun>(tx, sql`
    SELECT id AS "runId", workspace_id AS "workspaceId", automation_id AS "automationId", version AS "automationVersion",
           interpreter_version AS "interpreterVersion", state
    FROM automation_run WHERE state IN ('running', 'waiting') ORDER BY started_at, id`)),
};

/**
 * A new INTERPRETER_VERSION either adds its step here or the update is refused while runs started on the
 * old one are live.
 */
export const RUN_MIGRATIONS: ReadonlyArray<{ from: number; to: number }> = [];

export const engineInterpreter: InterpreterSupport = { current: INTERPRETER_VERSION, migrations: RUN_MIGRATIONS };
