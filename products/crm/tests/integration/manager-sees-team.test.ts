import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * A manager (PLAT-07; Corwin): a member an admin lets see the team's
 * numbers and records (`users.sees_team`, migration 0206). Against a real
 * Postgres: the switch and its audit, the session and the roster carrying it,
 * list_users showing it, and an MCP key reading the team as the screen does
 * while every admin-only tool stays an admin's.
 */
describe("a manager sees the team", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let members: typeof import("@/modules/auth/members");
  let auth: typeof import("@/modules/auth/service");
  let runtime: typeof import("@/mcp/runtime");
  let buildServer: typeof import("@/mcp/server").buildServer;

  const ADMIN = newId("usr");
  const MANAGER = newId("usr");
  const REP = newId("usr");

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    members = await import("@/modules/auth/members");
    auth = await import("@/modules/auth/service");
    runtime = await import("@/mcp/runtime");
    ({ buildServer } = await import("@/mcp/server"));
    await db.insert(schema.users).values([
      { id: ADMIN, email: `${ADMIN}@test.local`, name: "Admin", role: "admin" },
      { id: MANAGER, email: `${MANAGER}@test.local`, name: "Manager", role: "member" },
      { id: REP, email: `${REP}@test.local`, name: "Rep", role: "member" },
    ]);
  });

  afterAll(async () => {
    const { inArray } = await import("drizzle-orm");
    const ids = [ADMIN, MANAGER, REP];
    await db.delete(schema.auditEvents).where(inArray(schema.auditEvents.entityId, ids));
    await db.delete(schema.authSessions).where(inArray(schema.authSessions.userId, ids));
    await db.delete(schema.users).where(inArray(schema.users.id, ids));
    await sql.end({ timeout: 5 });
  });

  it("starts nobody on it, and a manager switches it on and off with an audit event each time", async () => {
    const { and, eq } = await import("drizzle-orm");
    const flag = async () => (await members.listMembers(db)).find((m) => m.id === MANAGER)?.seesTeam;
    expect(await flag()).toBe(false);
    await members.setMemberSeesTeam(db, ADMIN, MANAGER, true);
    expect(await flag()).toBe(true);
    // Unchanged writes nothing.
    await members.setMemberSeesTeam(db, ADMIN, MANAGER, true);
    const events = await db
      .select({ before: schema.auditEvents.before, after: schema.auditEvents.after, actor: schema.auditEvents.actorUserId })
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, MANAGER), eq(schema.auditEvents.action, "user.sees_team_changed")));
    expect(events).toEqual([{ before: { seesTeam: false }, after: { seesTeam: true }, actor: ADMIN }]);
    await expect(members.setMemberSeesTeam(db, ADMIN, newId("usr"), true)).rejects.toBeInstanceOf(members.MembershipError);
    // Still a member: the role is the suite's, and the permission is beside it.
    const [row] = await db.select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, MANAGER));
    expect(row?.role).toBe("member");
  });

  it("rides on the session, and list_users shows it, always true for a manager", async () => {
    const token = await auth.createSession(db, MANAGER);
    expect((await auth.validateSession(db, token))?.seesTeam).toBe(true);
    const listed = (await runtime.crm.listUsers()) as Array<{ id: string; seesTeam: boolean }>;
    const of = (id: string) => listed.find((u) => u.id === id)?.seesTeam;
    expect([of(ADMIN), of(MANAGER), of(REP)]).toEqual([true, true, false]);
  });

  it("reads the team's numbers over MCP as the screen does; a member still reads their own", async () => {
    const asked = { from: "2043-03-02", to: "2043-03-29" };
    const owner = async (caller: { userId: string; role: string }, ownerId?: string) =>
      ((await runtime.buildWriteLayer(caller).outreachActivity({ ...asked, ownerId })) as { ownerId: string | null }).ownerId;
    // The team (no ownerId) and another rep, for an admin and a manager.
    for (const caller of [{ userId: ADMIN, role: "admin" }, { userId: MANAGER, role: "member" }]) {
      expect(await owner(caller)).toBeNull();
      expect(await owner(caller, REP)).toBe(REP);
    }
    // A member asking for the team or a colleague gets their own.
    expect(await owner({ userId: REP, role: "member" })).toBe(REP);
    expect(await owner({ userId: REP, role: "member" }, MANAGER)).toBe(REP);
    // The call targets: a manager gets every scope, a member one.
    const scopes = async (caller: { userId: string; role: string }) =>
      ((await runtime.buildWriteLayer(caller).callTargetProgress({})) as { targets: unknown[] }).targets.length;
    expect(await scopes({ userId: MANAGER, role: "member" })).toBeGreaterThanOrEqual(1);
    expect(await scopes({ userId: REP, role: "member" })).toBe(1);
  });

  it("keeps every managers only tool and setup write a manager's", async () => {
    const tools = (caller: { userId: string; role: string }) => {
      const server = buildServer(runtime.crm, runtime.buildWriteLayer(caller), caller);
      return Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
    };
    const manager = tools({ userId: MANAGER, role: "member" });
    const admin = tools({ userId: ADMIN, role: "admin" });
    expect(manager).toEqual(tools({ userId: REP, role: "member" }));
    for (const name of ["list_jobs", "create_automation", "set_setting", "create_custom_field", "add_stage"]) {
      expect(admin).toContain(name);
      expect(manager).not.toContain(name);
    }
    // The binding refuses too, whatever registered it.
    const layer = runtime.buildWriteLayer({ userId: MANAGER, role: "member" });
    await expect((async () => layer.setTestRecord({ type: "lead", id: newId("lead"), isTest: true } as never))()).rejects.toThrow("Managers only");
  });
});
