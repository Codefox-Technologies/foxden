import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";
import type { RunResult } from "@/suite-mcp/runner";

/** Its person is told once, and an interrupted run shows on the job. */
describe("scheduled tasks that stop working", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let jobs: typeof import("@/modules/suite-schedules/service");
  const org = newId("org");
  const [ada, keyId] = [newId("idn"), newId("mck")];
  const [bot, botKey] = [newId("idn"), newId("mck")];
  const owner = newId("idn");
  const start = new Date("2027-03-01T08:00:00Z");
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);

  const make = async (identityId = ada, key = keyId) => {
    const made = await jobs.createSchedule(db, { identityId, keyId: key, tool: "foxden_shell", arguments: { script: "true" }, label: null, schedule: { kind: "interval", everyMinutes: 60 }, nextRunAt: start });
    if (!made.ok) throw new Error(made.code);
    return made.job.id;
  };
  const run = async (now: Date, result: Partial<RunResult>) => {
    const [claimed] = await jobs.claimDueSchedules(db, now, 10);
    await jobs.finishRun(db, { runId: claimed!.runId, scheduleId: claimed!.scheduleId, finishedAt: now, result: { outcome: "succeeded", errorCode: null, bytesIn: 0, bytesOut: 0, summary: null, pauseCode: null, ...result } });
  };
  const told = (who = ada) => sql<Array<{ title: string; href: string }>>`select title, href from inbox_notices where topic = 'schedule' and user_id = ${who} order by created_at`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    jobs = await import("@/modules/suite-schedules/service");
    await sql`insert into orgs (id, name, kind) values (${org}, 'Scheduled tasks test', 'client')`;
    for (const [id, kind] of [[ada, "person"], [bot, "agent"], [owner, "person"]] as const) {
      await sql`insert into identities (id, email, org_id, kind) values (${id}, ${`${randomBytes(4).toString("hex")}@schedule.test`}, ${org}, ${kind})`;
    }
    for (const [id, who] of [[keyId, ada], [botKey, bot]] as const) {
      await sql`insert into mcp_api_keys (id, identity_id, token_hash, label, prefix, resource) values (${id}, ${who}, ${randomBytes(16).toString("hex")}, 'test', 'cfs_test', 'suite')`;
    }
    await sql`insert into app_grants (id, identity_id, app, role) values (${newId("grt")}, ${owner}, 'management', 'owner')`;
  });
  beforeEach(async () => {
    await sql`delete from suite_mcp_schedules`;
    await sql`delete from inbox_notices where topic = 'schedule'`;
  });
  afterAll(async () => {
    await sql`delete from suite_mcp_schedules`;
    await sql`delete from inbox_notices where topic = 'schedule'`;
    await sql`delete from audit_log where entity_type = 'suite_schedule'`;
    await sql`delete from identities where org_id = ${org}`;
    await sql`delete from orgs where id = ${org}`;
    await sql.end();
  });

  it("tells its person when an app's refusal pauses it", async () => {
    const id = await make();
    await run(at(0), { outcome: "failed", errorCode: "upstream_403", pauseCode: "upstream_403" });
    expect((await jobs.listSchedulesFor(db, ada))[0]).toMatchObject({ id, status: "paused", pausedReason: "access:upstream_403" });
    expect(await told()).toEqual([{ title: "A scheduled task was paused", href: "/connections" }]);
  });

  it("tells the first failure only, until it has worked again", async () => {
    await make();
    await run(at(0), {});
    expect(await told()).toHaveLength(0);
    for (const minutes of [60, 120]) await run(at(minutes), { outcome: "failed", errorCode: "tool_error" });
    expect(await told()).toEqual([{ title: "A scheduled task did not work", href: "/connections" }]);
    await run(at(180), {});
    await run(at(240), { outcome: "failed", errorCode: "tool_error" });
    expect(await told()).toHaveLength(2);
  });

  it("tells an Owner about an agent's, on the page that lists it", async () => {
    await make(bot, botKey);
    await run(at(0), { outcome: "refused", errorCode: "key_revoked", pauseCode: "key_revoked" });
    expect(await told(bot)).toHaveLength(0);
    expect(await told(owner)).toEqual([{ title: "A scheduled task was paused", href: "/assistants#scheduled" }]);
  });

  it("shows a run the server left behind as failed, and never over a later one", async () => {
    await make();
    await run(at(0), {});
    await jobs.claimDueSchedules(db, at(60), 10);
    expect(await jobs.closeAbandonedRuns(db, at(65), at(75))).toBe(1);
    expect((await jobs.listSchedulesFor(db, ada))[0]).toMatchObject({ status: "active", lastOutcome: "failed", lastErrorCode: "interrupted" });
    expect(await told()).toHaveLength(1);

    await jobs.claimDueSchedules(db, at(120), 10);
    await run(at(180), {});
    expect(await jobs.closeAbandonedRuns(db, at(125), at(190))).toBe(1);
    expect((await jobs.listSchedulesFor(db, ada))[0]).toMatchObject({ lastOutcome: "succeeded" });
    expect(await told()).toHaveLength(1);
  });
});
