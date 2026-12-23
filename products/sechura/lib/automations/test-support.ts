import { sql } from "drizzle-orm";
import { applyNow } from "@/lib/changesets/proposals";
import type { ObjectTypeDef, Id } from "@/lib/core/types";
import { getDb } from "@/lib/db/client";
import { one, rows, withReadSnapshot } from "@/lib/db/tx";
import { drainJobs } from "@/lib/test/jobs";
import { defsOf, makeBoard, makePrincipal, makeStatus, makeType, seedWorkspace, type Seed } from "@/lib/test/factories";
import type { Actor } from "@/lib/access/actor";
import { registerAppWriteHooks } from "@/lib/write-hooks";

/**
 * A `job` type (status new → doing → done, priority, note, due, owner, helpers, a `tasks` link to `task`),
 * boards `jobs` (org) and `secret` (private, owned by Pat), and `task` with board `tasks`. Automations
 * publish through the real change-set path.
 */
export interface World {
  seed: Seed;
  job: ObjectTypeDef;
  task: ObjectTypeDef;
  jobs: Id; secret: Id; tasks: Id;
  pat: Actor; mo: Actor;
}

/**
 * `splitSecret`: Pat's private board gets a type of its own. A type shared by a private board and someone
 * else's board is frozen, so tests that change the job type as an admin take this.
 */
export async function world(opts: { splitSecret?: boolean } = {}): Promise<World> {
  registerAppWriteHooks();
  const seed = await seedWorkspace();
  const pat = await makePrincipal(seed, { name: "Pat" });
  const mo = await makePrincipal(seed, { name: "Mo" });
  const task = await makeType(seed, "task", "TSK", [{ key: "done", name: "Done", type: "checkbox" }, { key: "hours", name: "Hours", type: "number" }]);
  await makeType(seed, "job", "JOB", [
    { key: "priority", name: "Priority", type: "select", options: { choices: [{ label: "Low" }, { label: "High" }] } },
    { key: "note", name: "Note", type: "text" },
    { key: "due", name: "Due", type: "date" },
    { key: "owner", name: "Owner", type: "person" },
    { key: "helpers", name: "Helpers", type: "people" },
    { key: "count", name: "Count", type: "number" },
    { key: "tasks", name: "Tasks", type: "link", options: { targetObjectTypeId: task.id } },
    { key: "time", name: "Time", type: "time_tracking" },
  ]);
  const jobDefs0 = await withReadSnapshot((tx) => one<{ id: Id }>(tx, sql`SELECT id FROM object_type WHERE key = 'job'`));
  await makeStatus(seed, jobDefs0!.id, "status", [{ key: "new" }, { key: "doing" }, { key: "done", category: "done" }]);
  const job = await defsOf(jobDefs0!.id);
  const jobs = (await makeBoard(seed, job.id, "jobs")).id;
  const secretType = opts.splitSecret ? (await makeType(seed, "secret_job", "SJB", [{ key: "note", name: "Note", type: "text" }])).id : job.id;
  const secret = (await makeBoard(seed, secretType, "secret", { owner: pat, visibility: "private" })).id;
  const tasks = (await makeBoard(seed, task.id, "tasks")).id;
  return { seed, job, task: await defsOf(task.id), jobs, secret, tasks, pat, mo };
}

export async function publish(w: World, ops: unknown[]): Promise<void> {
  await applyNow(w.seed.admin, { operations: ops });
}

export const automation = (key: string, definition: unknown, extra: Record<string, unknown> = {}) =>
  ({ op: "create_automation", key, name: key, objectType: "job", boards: ["jobs"], definition, ...extra });

export const drain = () => drainJobs();

export async function runsOf(automationKey: string) {
  return rows<{ id: Id; state: string; version: number; record_id: Id | null; error: unknown; depth: number }>(getDb() as never, sql`
    SELECT r.id, r.state, r.version, r.record_id, r.error, r.depth FROM automation_run r JOIN automation a ON a.id = r.automation_id
    WHERE a.key = ${automationKey} ORDER BY r.started_at, r.id`);
}

export async function q<T = Record<string, unknown>>(query: ReturnType<typeof sql>): Promise<T[]> {
  return rows<T>(getDb() as never, query);
}

export { seedWorkspace };
