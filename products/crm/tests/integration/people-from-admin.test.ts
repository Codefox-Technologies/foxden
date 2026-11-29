import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

/**
 * FNC-497, against a real Postgres: with Codefox Admin managing people, the
 * roles it grants reach `users` through the People services (audited, Admin as
 * the author), and a manager invited from Admin signs in seeing the team.
 * The switch and the feed's fold are faked; everything under them is real.
 */
const grants = vi.hoisted(() => new Map<string, string>());
/** When each grant was given; absent is "long ago", as the shared runtime reads a grant with no date. */
const grantedAt = vi.hoisted(() => new Map<string, string>());
vi.mock("@/config/env", async (original) => {
  const real = await original<typeof import("@/config/env")>();
  return { ...real, features: { ...real.features, peopleFromAdmin: () => true } };
});
vi.mock("@/modules/access/feed", () => ({
  grantedRoles: async () => grants,
  liveGrants: async () =>
    new Map([...grants].map(([id, role]) => [id, { role, grantedAt: grantedAt.get(id) ?? new Date(0).toISOString() }])),
}));

describe("people managed in Codefox Admin", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let people: typeof import("@/modules/access/people-from-admin");
  let members: typeof import("@/modules/auth/members");
  let auth: typeof import("@/modules/auth/service");

  const OLD_ADMIN = newId("usr");
  const NEW_ADMIN = newId("usr");
  const MANAGER = newId("usr");
  const AGENT = newId("usr");
  const made = [OLD_ADMIN, NEW_ADMIN, MANAGER, AGENT];
  const invited = `${newId("usr")}@test.local`;

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    people = await import("@/modules/access/people-from-admin");
    members = await import("@/modules/auth/members");
    auth = await import("@/modules/auth/service");
    await db.insert(schema.users).values([
      { id: OLD_ADMIN, email: `${OLD_ADMIN}@test.local`, name: "Old admin", role: "admin" },
      { id: NEW_ADMIN, email: `${NEW_ADMIN}@test.local`, name: "New admin", role: "member" },
      { id: MANAGER, email: `${MANAGER}@test.local`, name: "Manager", role: "member" },
      { id: AGENT, email: `${AGENT}@test.local`, name: "Agent", role: "member", kind: "agent" },
    ]);
  });

  afterAll(async () => {
    const { inArray, sql } = await import("drizzle-orm");
    const ids = [...made];
    const [signedIn] = await db.select({ id: schema.users.id }).from(schema.users).where(sql`lower(${schema.users.email}) = ${invited}`);
    if (signedIn) ids.push(signedIn.id);
    await db.delete(schema.userInvites).where(sql`lower(${schema.userInvites.email}) = ${invited}`);
    await db.delete(schema.users).where(inArray(schema.users.id, ids));
  });

  async function row(id: string) {
    const all = await members.listMembers(db);
    const m = all.find((x) => x.id === id)!;
    return { role: m.role, seesTeam: m.seesTeam };
  }

  it("folds Admin's grants onto users, promoting first, never the agent", async () => {
    grants.clear();
    grants.set(OLD_ADMIN, "member").set(NEW_ADMIN, "admin").set(MANAGER, "manager").set(AGENT, "admin");
    expect(await people.syncRolesFromAdmin(db)).toEqual({ changed: 3, refused: 0, reactivated: 0 });
    expect(await row(NEW_ADMIN)).toEqual({ role: "admin", seesTeam: false });
    expect(await row(OLD_ADMIN)).toEqual({ role: "member", seesTeam: false });
    expect(await row(MANAGER)).toEqual({ role: "member", seesTeam: true });
    expect(await row(AGENT)).toEqual({ role: "member", seesTeam: false });

    const { and, eq } = await import("drizzle-orm");
    const audits = await db
      .select({ action: schema.auditEvents.action, actor: schema.auditEvents.actorUserId, after: schema.auditEvents.after })
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityType, "user"), eq(schema.auditEvents.entityId, MANAGER)));
    expect(audits).toContainEqual({ action: "user.sees_team_changed", actor: null, after: { seesTeam: true, via: "codefox-admin" } });

    // Agreement is a no-op: no second write, no second audit row.
    expect(await people.syncRolesFromAdmin(db)).toEqual({ changed: 0, refused: 0, reactivated: 0 });
  });

  it("switches back on a person Fennec deactivated when Admin grants Fennec again after it, audited via codefox-admin", async () => {
    const { and, eq } = await import("drizzle-orm");
    const disabledAt = async () =>
      (await db.select({ at: schema.users.disabledAt }).from(schema.users).where(eq(schema.users.id, MANAGER)))[0]!.at;
    grants.clear();
    grants.set(NEW_ADMIN, "admin").set(MANAGER, "manager");
    await members.setMemberActive(db, NEW_ADMIN, MANAGER, false);
    const off = (await disabledAt())!;

    // The grant Fennec already overruled (given before the deactivation) switches nobody on.
    grantedAt.set(MANAGER, new Date(off.getTime() - 60_000).toISOString());
    expect(await people.syncRolesFromAdmin(db)).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    expect(await disabledAt()).not.toBeNull();

    // Revoked in Admin: no live grant, nothing written here; enforcement alone keeps them out.
    grants.delete(MANAGER);
    expect(await people.syncRolesFromAdmin(db)).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    expect(await disabledAt()).not.toBeNull();

    // Granted again since: back on, with Admin as the author.
    grants.set(MANAGER, "manager");
    grantedAt.set(MANAGER, new Date(off.getTime() + 60_000).toISOString());
    expect(await people.syncRolesFromAdmin(db)).toEqual({ changed: 0, refused: 0, reactivated: 1 });
    expect(await disabledAt()).toBeNull();
    const [enabled] = await db
      .select({ actor: schema.auditEvents.actorUserId, after: schema.auditEvents.after })
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, MANAGER), eq(schema.auditEvents.action, "user.enabled")));
    expect(enabled).toEqual({ actor: null, after: { via: "codefox-admin" } });

    // Active people are never touched, and a revoke never switches anybody off from here.
    grants.delete(MANAGER);
    expect(await people.syncRolesFromAdmin(db)).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    expect(await disabledAt()).toBeNull();
    grants.set(MANAGER, "manager");
    grantedAt.delete(MANAGER);
  });

  it("applies the role Admin asserted at sign-in, and ignores a word it has no meaning for", async () => {
    await people.foldSignInRole(db, MANAGER, "member");
    expect(await row(MANAGER)).toEqual({ role: "member", seesTeam: false });
    await people.foldSignInRole(db, MANAGER, "owner");
    expect(await row(MANAGER)).toEqual({ role: "member", seesTeam: false });
  });

  it("signs a manager invited from Admin in as a member who sees the team", async () => {
    expect(await members.receiveMemberInvitation(db, { email: invited, role: "member", seesTeam: true })).toEqual({
      status: "invited",
      externalUserId: null,
    });
    const user = await db.transaction((tx) => auth.findOrCreateSsoUser(tx, { email: invited, name: null }, "codefox_sso"));
    expect(user?.role).toBe("member");
    expect(await row(user!.id)).toEqual({ role: "member", seesTeam: true });
  });
});
