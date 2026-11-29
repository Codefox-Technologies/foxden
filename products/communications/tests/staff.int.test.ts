import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listStaff, login, provisionUser, resolveSession, setInboxAccess, setUserRole, setUserStatus } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { gatewayActor } from "./helpers/gateway";

describe("staff management", () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => resetTestDatabase());
  afterAll(async () => close?.());

  it("lists staff with their role, status and inbox grants", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const staff = await listStaff(db, admin);
    expect(staff.map((s) => s.email)).toEqual(["admin@example.test", "member@example.test"]);
    expect(staff.find((s) => s.id === member.id)).toMatchObject({ role: "member", status: "active", inboxIds: [] });
  });

  it("disables and re-enables a member, revoking their sessions and gateway calls at once", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const session = await login(db, { email: member.email, password: "a-long-test-password" });

    const disabled = await setUserStatus(db, admin, member.id, false);
    expect(disabled.status).toBe("deactivated");
    expect(await resolveSession(db, session.token)).toBeNull();
    expect(await gatewayActor(db, member.id)).toBeNull();

    const enabled = await setUserStatus(db, admin, member.id, true);
    expect(enabled.status).toBe("active");
  });

  it("refuses to disable the last active administrator", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    await expect(setUserStatus(db, admin, admin.id, false)).rejects.toMatchObject({ code: "auth.last_admin", status: 409 });
  });

  /**
   * The gap this closes: a role was written once, at creation, and never again. On Codefox's own install that
   * left the product owner a member looking at an empty inbox, because visibility is `role = 'admin'` or a
   * matching grant — and the only fix was a grant written by a script.
   */
  it("promotes a member, demotes an administrator, and leaves the inbox grants alone in both directions", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const inbox = "00000000-0000-4000-8000-000000000001";
    expect(await setInboxAccess(db, admin, { userId: member.id, inboxId: inbox, action: "grant" })).toBe("granted");

    const promoted = await setUserRole(db, admin, member.id, "admin");
    expect(promoted).toMatchObject({ role: "admin", status: "active", inboxIds: [inbox] });
    // Already an administrator: answered unchanged rather than refused, and nothing is recorded.
    expect(await setUserRole(db, admin, member.id, "admin")).toMatchObject({ role: "admin", inboxIds: [inbox] });

    // The grant survived the round trip, so the demoted account returns to the inbox it had as a member rather
    // than to nothing — which is the whole reason a promotion does not clear the rows it makes redundant.
    const demoted = await setUserRole(db, admin, member.id, "member");
    expect(demoted).toMatchObject({ role: "member", inboxIds: [inbox] });
    expect((await listStaff(db, admin)).find((entry) => entry.id === member.id)).toMatchObject({ role: "member", inboxIds: [inbox] });

    // The trap this answers: an administrator who never held a grant becomes a member who can see nothing. The
    // write says so instead of leaving the caller to find out.
    const stranded = await setUserRole(db, admin, member.id, "admin");
    expect(stranded.inboxIds).toEqual([inbox]);
    const other = await provisionUser(db, { email: "other@example.test", name: "Other", password: "a-long-test-password", role: "admin" });
    expect(await setUserRole(db, admin, other.id, "member")).toMatchObject({ role: "member", inboxIds: [] });

    const trail = await db.execute(sql`
      select action, actor_user_id, details ->> 'targetId' as target, details ->> 'fromRole' as from_role, details ->> 'toRole' as to_role
      from audit_events where action = 'staff_role_changed' order by created_at, id`);
    expect(trail).toEqual([
      { action: "staff_role_changed", actor_user_id: admin.id, target: member.id, from_role: "member", to_role: "admin" },
      { action: "staff_role_changed", actor_user_id: admin.id, target: member.id, from_role: "admin", to_role: "member" },
      { action: "staff_role_changed", actor_user_id: admin.id, target: member.id, from_role: "member", to_role: "admin" },
      { action: "staff_role_changed", actor_user_id: admin.id, target: other.id, from_role: "admin", to_role: "member" },
    ]);
  });

  it("refuses to demote the last active administrator, and refuses a member the tool at all", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });

    // Including on their own account: self-demotion is allowed, but not when it is the last one standing.
    await expect(setUserRole(db, admin, admin.id, "member")).rejects.toMatchObject({ code: "auth.last_admin", status: 409 });
    await expect(setUserRole(db, member, member.id, "admin")).rejects.toMatchObject({ code: "auth.forbidden", status: 403 });
    await expect(setUserRole(db, admin, member.id, "owner" as "admin")).rejects.toMatchObject({ code: "auth.invalid_role", status: 400 });
    expect((await listStaff(db, admin)).map((entry) => entry.role)).toEqual(["admin", "member"]);

    // A second administrator is what makes stepping back possible — the invariant is "one active administrator",
    // not "never yourself".
    await setUserRole(db, admin, member.id, "admin");
    expect(await setUserRole(db, admin, admin.id, "member")).toMatchObject({ role: "member" });
    // And a deactivated administrator does not hold the instance up: the remaining active one is still the last.
    const left = await provisionUser(db, { email: "left@example.test", name: "Left", password: "a-long-test-password", role: "admin" });
    await setUserStatus(db, member, left.id, false);
    await expect(setUserRole(db, member, member.id, "member")).rejects.toMatchObject({ code: "auth.last_admin" });
  });

  it("allows disabling one manager while another manager is active", async () => {
    const first = await provisionUser(db, { email: "admin1@example.test", name: "Admin One", password: "a-long-test-password", role: "admin" });
    const second = await provisionUser(db, { email: "admin2@example.test", name: "Admin Two", password: "a-long-test-password", role: "admin" });
    const disabled = await setUserStatus(db, first, second.id, false);
    expect(disabled.status).toBe("deactivated");
  });
});
