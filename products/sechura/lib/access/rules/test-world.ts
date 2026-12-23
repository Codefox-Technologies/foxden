import { applyNow } from "@/lib/changesets/proposals";
import { createRecord } from "@/lib/core/records/commands";
import { addField } from "@/lib/core/schema/commands";
import type { BoardRow, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { withCommandTx } from "@/lib/db/tx";
import type { Actor } from "@/lib/access/actor";
import { addMember, defsOf, makeBoard, makePrincipal, makeStatus, makeType, run, seedWorkspace, type Seed } from "@/lib/test/factories";
import { drainJobs } from "@/lib/test/jobs";
import { registerAppWriteHooks } from "@/lib/write-hooks";

/**
 * A `job` type on the org board `jobs`, owned by Owen (a member, so the rules cover him), and a `project`
 * type on `projects` linking jobs, with two rollups.
 * north_only: members (not admins, not bundle `finance`) read only jobs whose region is North
 * no_*: hide `internal`, `rate`, `total` (= rate × 2), `auditor` (a participant field), `docs` and
 * `rate_sum` from everyone but admins and `finance`
 * code_ro: `code` read-only for members
 * People: Ada (admin, seed), Owen (owner of `jobs`), Mo (member), Fi (member, in `finance`), Gus (guest on
 * `jobs`), Agent (on `jobs`).
 * Jobs: J1 North; J2 South; J3 South with Mo as owner (a participant); J4 South with Mo as auditor
 * (through a field hidden from him).
 * Projects: P1 → J1, J2; P2 → J1.
 */
export interface RWorld {
  seed: Seed;
  job: ObjectTypeDef; project: ObjectTypeDef;
  jobs: BoardRow; projects: BoardRow;
  owen: Actor; mo: Actor; fi: Actor; gus: Actor; agent: Actor;
  j1: RecordRow; j2: RecordRow; j3: RecordRow; j4: RecordRow;
  p1: RecordRow; p2: RecordRow;
}

export const HIDDEN_FOR = { appliesTo: "everyone", except: ["admins", "bundle:finance"] } as const;

export function hide(key: string, field: string, objectType = "job") {
  return { op: "create_field_rule", key, objectType, field, access: "hidden", ...HIDDEN_FOR };
}

export async function rworld(): Promise<RWorld> {
  registerAppWriteHooks();
  const seed = await seedWorkspace();
  const owen = await makePrincipal(seed, { name: "Owen" });
  const mo = await makePrincipal(seed, { name: "Mo" });
  const fi = await makePrincipal(seed, { name: "Fi" });
  const gus = await makePrincipal(seed, { kind: "guest", name: "Gus" });
  const agent = await makePrincipal(seed, { kind: "agent", name: "Agent" });
  const job0 = await makeType(seed, "job", "JOB", [
    { key: "region", name: "Region", type: "text" },
    { key: "note", name: "Note", type: "text" },
    { key: "internal", name: "Internal", type: "text" },
    { key: "rate", name: "Rate", type: "currency", options: { currency: "GBP" } },
    { key: "code", name: "Code", type: "text" },
    { key: "hours", name: "Hours", type: "number" },
    { key: "owner", name: "Owner", type: "person", options: { participant: true } },
    { key: "auditor", name: "Auditor", type: "person", options: { participant: true } },
    { key: "docs", name: "Docs", type: "file" },
  ]);
  await makeStatus(seed, job0.id, "status", [{ key: "open" }, { key: "done", category: "done" }]);
  await withCommandTx((tx) => addField(tx, seed.system, { objectTypeId: job0.id, key: "total", name: "Total", type: "formula", options: { formula: "{rate} * 2" } }));
  const project0 = await makeType(seed, "project", "PRJ", [{ key: "jobs", name: "Jobs", type: "link", options: { targetObjectTypeId: job0.id } }]);
  await withCommandTx(async (tx) => {
    await addField(tx, seed.system, { objectTypeId: project0.id, key: "job_hours", name: "Job hours", type: "rollup", options: { via: "jobs", sourceField: "hours", agg: "sum" } });
    await addField(tx, seed.system, { objectTypeId: project0.id, key: "rate_sum", name: "Rate sum", type: "rollup", options: { via: "jobs", sourceField: "rate", agg: "sum" } });
  });
  const job = await defsOf(job0.id);
  const project = await defsOf(project0.id);
  const jobs = await makeBoard(seed, job.id, "jobs", { owner: owen });
  const projects = await makeBoard(seed, project.id, "projects");
  await addMember(seed, jobs.id, gus, "edit_content");
  await addMember(seed, jobs.id, agent, "edit_content");

  await applyNow(seed.admin, {
    operations: [
      { op: "create_role_bundle", key: "finance", name: "Finance", members: [fi.principal.email] },
      {
        op: "create_record_rule", key: "north_only", objectType: "job", board: "jobs", actions: ["read"],
        condition: { op: "eq", left: { field: "region" }, right: "North" }, appliesTo: ["members"], except: ["bundle:finance"],
      },
      hide("no_internal", "internal"), hide("no_rate", "rate"), hide("no_total", "total"),
      hide("no_auditor", "auditor"), hide("no_docs", "docs"), hide("no_rate_sum", "rate_sum", "project"),
      { op: "create_field_rule", key: "code_ro", objectType: "job", field: "code", access: "read_only", appliesTo: ["members"] },
    ],
  });

  const mk = (board: string, title: string, values: Record<string, unknown>) => run(seed.admin, (ctx) => createRecord(ctx, { board, title, values }));
  const j1 = await mk("jobs", "Job one", { region: "North", note: "alpha", internal: "zulu secret", rate: 1000, code: "C1", hours: 5 });
  const j2 = await mk("jobs", "Job two", { region: "South", note: "bravo", internal: "yankee", rate: 2000, hours: 7 });
  const j3 = await mk("jobs", "Job three", { region: "South", note: "charlie", owner: mo.principal.id, rate: 3000, hours: 9 });
  const j4 = await mk("jobs", "Job four", { region: "South", note: "delta", auditor: mo.principal.id, rate: 4000 });
  const p1 = await mk("projects", "Project one", { jobs: [j1.id, j2.id] });
  const p2 = await mk("projects", "Project two", { jobs: [j1.id] });
  await drainJobs();
  return { seed, job, project, jobs, projects, owen, mo, fi, gus, agent, j1, j2, j3, j4, p1, p2 };
}

export const ids = (rs: Array<{ id: Id }>) => rs.map((r) => r.id).sort();
