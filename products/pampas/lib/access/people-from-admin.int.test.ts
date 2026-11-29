import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { LastAdminError } from "@codefox/shared/access/membership.ts";
import { db } from "@/lib/db/client";
import { auditEvents, users } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { setRoleFromAdmin } from "./people-from-admin";

/** The role write against Postgres: the shared `changeRoleLocked` with Pampas' lock, table and audit. */
describe("setRoleFromAdmin", () => {
  beforeEach(async () => {
    await resetDb();
    await db.insert(users).values([
      { id: "usr_admin", email: "admin@example.com", name: "Admin", role: "admin" },
      { id: "usr_member", email: "member@example.com", name: "Member", role: "member" },
    ]);
  });

  const roleOf = async (id: string) => (await db.select({ role: users.role }).from(users).where(eq(users.id, id)))[0]?.role;
  const audits = () => db.select().from(auditEvents).where(eq(auditEvents.action, "user.role_changed"));

  it("writes the role and one audit row as the system", async () => {
    await setRoleFromAdmin(db, "usr_member", "admin");
    expect(await roleOf("usr_member")).toBe("admin");
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "system", targetId: "usr_member", meta: { from: "member", to: "admin", via: "codefox-admin" } });
  });

  it("refuses demoting the last manager with the shared LastAdminError and keeps the row", async () => {
    await expect(setRoleFromAdmin(db, "usr_admin", "member")).rejects.toBeInstanceOf(LastAdminError);
    expect(await roleOf("usr_admin")).toBe("admin");
    expect(await audits()).toHaveLength(0);
  });

  it("an unchanged role and a missing row are silent no-ops", async () => {
    await setRoleFromAdmin(db, "usr_member", "member");
    await setRoleFromAdmin(db, "usr_nobody", "admin");
    expect(await audits()).toHaveLength(0);
  });
});
