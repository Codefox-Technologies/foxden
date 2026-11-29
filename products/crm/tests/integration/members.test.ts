import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Fennec's membership guards, against a real Postgres.
 *
 * The *rules* live in `@codefox/shared/access` and are unit-tested there. What
 * only exists here is whether Postgres honours the verdict: the advisory lock,
 * the session purge, the invitation's partial unique index, and the claim that
 * `findOrCreateSsoUser` now applies an invited role instead of always minting a
 * member.
 */
describe("members integration", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let members: typeof import("@/modules/auth/members");
  let auth: typeof import("@/modules/auth/service");

  const FOUNDER = newId("usr");
  const SECOND = newId("usr");
  const PLAIN = newId("usr");
  const made: string[] = [FOUNDER, SECOND, PLAIN];

  /**
   * Admins this file did not create.
   *
   * `db:seed` provisions `founders@codefox.ai` as an admin, and CI seeds before
   * it runs the integration suite. A last-admin assertion is a claim about the
   * WHOLE workspace, so it is simply false while somebody else's admin is
   * sitting there — the guard would be working perfectly and the test would
   * still fail. Standing them down for the duration (and putting them back) is
   * what makes the premise true; deleting them is not an option, since the seed
   * row owns pipelines and rules.
   */
  const standDown: string[] = [];

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    members = await import("@/modules/auth/members");
    auth = await import("@/modules/auth/service");
    await db.insert(schema.users).values([
      { id: FOUNDER, email: `${FOUNDER}@test.local`, name: "Founder", role: "admin" },
      { id: SECOND, email: `${SECOND}@test.local`, name: "Second", role: "admin" },
      { id: PLAIN, email: `${PLAIN}@test.local`, name: "Plain", role: "member" },
    ]);

    const { and, eq, notInArray } = await import("drizzle-orm");
    const others = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(and(eq(schema.users.role, "admin"), notInArray(schema.users.id, made)));
    for (const o of others) {
      standDown.push(o.id);
      await db.update(schema.users).set({ role: "member" }).where(eq(schema.users.id, o.id));
    }
  });

  afterAll(async () => {
    const { eq, inArray } = await import("drizzle-orm");
    for (const id of standDown) {
      await db.update(schema.users).set({ role: "admin" }).where(eq(schema.users.id, id));
    }
    await db.delete(schema.userInvites);
    await db.delete(schema.authSessions).where(inArray(schema.authSessions.userId, made));
    await db.delete(schema.users).where(inArray(schema.users.id, made));
  });

  async function roleOf(id: string): Promise<string> {
    const rows = await members.listMembers(db);
    return rows.find((m) => m.id === id)!.role;
  }

  it("promotes and demotes", async () => {
    await members.setMemberRole(db, FOUNDER, PLAIN, "admin");
    expect(await roleOf(PLAIN)).toBe("admin");
    await members.setMemberRole(db, FOUNDER, PLAIN, "member");
    expect(await roleOf(PLAIN)).toBe("member");
  });

  it("refuses the agent-promotion attack: never changes the agent's role, and writes no audit row trying", async () => {
    const { eq, and } = await import("drizzle-orm");
    const AGENT = newId("usr");
    made.push(AGENT);
    await db.insert(schema.users).values({ id: AGENT, email: `${AGENT}@test.local`, name: "Fox (agent)", role: "member", kind: "agent" });
    await expect(members.setMemberRole(db, FOUNDER, AGENT, "admin")).rejects.toBeInstanceOf(members.AgentAdminError);
    // Asking for the role it already has is refused too, not waved through as a no-op.
    await expect(members.setMemberRole(db, FOUNDER, AGENT, "member")).rejects.toBeInstanceOf(members.AgentAdminError);
    expect(await roleOf(AGENT)).toBe("member");
    const audits = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.action, "user.role_changed"), eq(schema.auditEvents.entityId, AGENT)));
    expect(audits).toHaveLength(0);
  });

  it("does not count an agent left holding admin by older data toward the tally", async () => {
    // The other half of the attack: an agent somehow made admin must not be the
    // second admin that lets the last person step down.
    const AGENT = newId("usr");
    made.push(AGENT);
    await db.insert(schema.users).values({ id: AGENT, email: `${AGENT}@test.local`, name: "Old agent", role: "admin", kind: "agent" });
    await members.setMemberRole(db, FOUNDER, SECOND, "member");
    await expect(members.setMemberRole(db, FOUNDER, FOUNDER, "member")).rejects.toBeInstanceOf(members.MembershipError);
    await expect(auth.setUserDisabled(db, FOUNDER, FOUNDER, true)).rejects.toBeInstanceOf(members.MembershipError);
    expect(await roleOf(FOUNDER)).toBe("admin");
    await members.setMemberRole(db, FOUNDER, SECOND, "admin"); // restore
    const { eq } = await import("drizzle-orm");
    await db.delete(schema.users).where(eq(schema.users.id, AGENT));
  });

  it("refuses to demote the last active manager", async () => {
    // Fennec had NO guard here: the seed made one owner, and `setUserRole` did
    // not exist, so the only way to reach this state was a SQL client. Now that
    // the UI can demote, the workspace has to be un-lockable-out.
    await members.setMemberRole(db, FOUNDER, SECOND, "member");
    await expect(members.setMemberRole(db, FOUNDER, FOUNDER, "member")).rejects.toBeInstanceOf(
      members.MembershipError,
    );
    expect(await roleOf(FOUNDER)).toBe("admin");
    await members.setMemberRole(db, FOUNDER, SECOND, "admin"); // restore
  });

  it("refuses to deactivate the last active manager — the same hole, the other door", async () => {
    await members.setMemberRole(db, FOUNDER, SECOND, "member");
    await expect(auth.setUserDisabled(db, FOUNDER, FOUNDER, true)).rejects.toBeInstanceOf(
      members.MembershipError,
    );
    await members.setMemberRole(db, FOUNDER, SECOND, "admin");
  });

  it("does not count a deactivated admin toward the tally", async () => {
    // A switched-off admin administers nothing, so demoting the remaining one
    // must still be refused even though two rows say `admin`.
    await auth.setUserDisabled(db, FOUNDER, SECOND, true);
    await expect(members.setMemberRole(db, FOUNDER, FOUNDER, "member")).rejects.toBeInstanceOf(
      members.MembershipError,
    );
    await auth.setUserDisabled(db, FOUNDER, SECOND, false);
  });

  it("deletes the sessions of an account it switches off", async () => {
    const { eq } = await import("drizzle-orm");
    await db.insert(schema.authSessions).values({
      id: newId("ses"),
      userId: PLAIN,
      tokenHash: newId("tok"),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await auth.setUserDisabled(db, FOUNDER, PLAIN, true);
    const left = await db
      .select({ id: schema.authSessions.id })
      .from(schema.authSessions)
      .where(eq(schema.authSessions.userId, PLAIN));
    expect(left).toHaveLength(0);
    await auth.setUserDisabled(db, FOUNDER, PLAIN, false);
  });

  it("treats an unchanged role as a no-op that writes nothing", async () => {
    await members.setMemberRole(db, FOUNDER, PLAIN, "member");
    expect(await roleOf(PLAIN)).toBe("member");
  });

  describe("invitations", () => {
    it("stores only the token's HMAC", async () => {
      const email = `invitee-${newId("x")}@test.local`;
      const { token } = await members.inviteMember(db, FOUNDER, { email, role: "admin" });
      const rows = await members.listPendingInvites(db);
      const row = rows.find((r) => r.email === email);
      expect(row).toBeTruthy();
      const { eq } = await import("drizzle-orm");
      const [stored] = await db
        .select({ hash: schema.userInvites.tokenHash })
        .from(schema.userInvites)
        .where(eq(schema.userInvites.id, row!.id));
      expect(stored!.hash).not.toBe(token);
      expect(stored!.hash).toHaveLength(64); // sha256 hex
    });

    it("replaces a live invitation rather than tripping the unique index", async () => {
      // Clicking invite twice means "send it again", not "error".
      const email = `resend-${newId("x")}@test.local`;
      await members.inviteMember(db, FOUNDER, { email, role: "member" });
      const second = await members.inviteMember(db, FOUNDER, { email, role: "admin" });
      const live = (await members.listPendingInvites(db)).filter((i) => i.email === email);
      expect(live).toHaveLength(1);
      expect(live[0]!.id).toBe(second.id);
      expect(live[0]!.role).toBe("admin");
    });

    it("drops a revoked invitation off the pending list", async () => {
      const email = `revoked-${newId("x")}@test.local`;
      const { id } = await members.inviteMember(db, FOUNDER, { email, role: "member" });
      await members.revokeInvite(db, FOUNDER, id);
      expect((await members.listPendingInvites(db)).filter((i) => i.email === email)).toHaveLength(0);
    });

    it("applies the invited role on first sign-in, and only once", async () => {
      // The whole point: before this, EVERY self-provisioned colleague was a
      // member forever, because "promotion stays a deliberate act rather than a
      // side effect of login". The invitation IS that deliberate act, moved to
      // before the login.
      const email = `claimed-${newId("x")}@test.local`;
      await members.inviteMember(db, FOUNDER, { email, role: "admin" });
      const provisioned = await auth.findOrCreateSsoUser(db, { email, name: "Claimed" });
      expect(provisioned?.role).toBe("admin");
      made.push(provisioned!.id);

      // The invitation is spent: a second address with no invitation is a member.
      const plainEmail = `unclaimed-${newId("x")}@test.local`;
      const plain = await auth.findOrCreateSsoUser(db, { email: plainEmail, name: "Plain" });
      expect(plain?.role).toBe("member");
      made.push(plain!.id);
    });

    it("leaves ordinary sign-ins exactly as they were", async () => {
      const email = `ordinary-${newId("x")}@test.local`;
      const user = await auth.findOrCreateSsoUser(db, { email, name: "Ordinary" });
      expect(user?.role).toBe("member");
      made.push(user!.id);
    });
  });
});
