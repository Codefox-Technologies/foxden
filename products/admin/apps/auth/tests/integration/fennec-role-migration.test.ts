import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Migration 0014 — the data half of Fennec's `owner` -> `admin` rename.
 *
 * Re-runs the migration's own SQL against rows shaped like production's. That
 * is the point: by the time this suite runs, the migration has already been
 * applied to an empty database, so it has proved nothing. Seeding the stale
 * shape and running the file is the only way to see what it does to real rows.
 *
 * Re-running is legal because both statements are no-ops once applied — which
 * is itself one of the things asserted here.
 *
 * The jsonb half is why this file exists. `invitations.apps` is NOT NULL, and
 * `jsonb_agg` over an empty array returns NULL, so a version of that statement
 * without the `@>` guard would null out every invitation that grants no apps.
 * It would also silently reorder the array if the aggregate dropped its
 * `ORDER BY`, and the invitee is shown that array in order.
 */

const MIGRATION = fileURLToPath(
  new URL("../../src/db/migrations/0014_fennec_role_admin.sql", import.meta.url),
);

describe("0014 rewrites Fennec's stale owner role, and nothing else", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const orgId = newId("org");
  const identityId = newId("idn");
  const inviteIds = { fennec: newId("inv"), management: newId("inv"), empty: newId("inv"), mixed: newId("inv") };
  const grantIds = { live: newId("grt"), revoked: newId("grt"), member: newId("grt"), management: newId("grt"), recall: newId("grt") };

  async function runMigration() {
    await sql.unsafe(await readFile(MIGRATION, "utf8"));
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, inArray } = await import("drizzle-orm"));

    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db
      .insert(schema.identities)
      .values({ id: identityId, email: `${identityId}@test.local`, name: "Role Migration", orgId });

    // One row per case the WHERE clauses have to separate. The revoked grant is
    // deliberate: 0059 on Fennec's side was an `ALTER TYPE ... RENAME VALUE`,
    // which rewrote history by definition, so this must too.
    await db.insert(schema.appGrants).values([
      { id: grantIds.live, identityId, app: "fennec", role: "owner" },
      { id: grantIds.revoked, identityId, app: "fennec", role: "owner", revokedAt: new Date("2026-08-01") },
      { id: grantIds.member, identityId, app: "fennec", role: "member", revokedAt: new Date("2026-08-02") },
      { id: grantIds.management, identityId, app: "management", role: "owner", revokedAt: new Date("2026-08-03") },
      { id: grantIds.recall, identityId, app: "recall", role: "admin", revokedAt: new Date("2026-08-04") },
    ]);

    const expiresAt = new Date("2099-01-01");
    await db.insert(schema.invitations).values([
      { id: inviteIds.fennec, orgId, email: "a@test.local", tokenHash: `h-${inviteIds.fennec}`, expiresAt, apps: [{ app: "fennec", role: "owner" }] },
      { id: inviteIds.management, orgId, email: "b@test.local", tokenHash: `h-${inviteIds.management}`, expiresAt, apps: [{ app: "management", role: "owner" }] },
      { id: inviteIds.empty, orgId, email: "c@test.local", tokenHash: `h-${inviteIds.empty}`, expiresAt, apps: [] },
      {
        id: inviteIds.mixed,
        orgId,
        email: "d@test.local",
        tokenHash: `h-${inviteIds.mixed}`,
        expiresAt,
        apps: [
          { app: "recall", role: "member" },
          { app: "fennec", role: "owner" },
          { app: "corsac", role: "admin" },
        ],
      },
    ]);

    await runMigration();
  });

  afterAll(async () => {
    await db.delete(schema.invitations).where(inArray(schema.invitations.id, Object.values(inviteIds)));
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
    await sql.end();
  });

  async function grants() {
    const rows = await db
      .select({ id: schema.appGrants.id, app: schema.appGrants.app, role: schema.appGrants.role })
      .from(schema.appGrants)
      .where(eq(schema.appGrants.identityId, identityId));
    return new Map(rows.map((r) => [r.id, r.role]));
  }

  async function apps(id: string) {
    const rows = await db
      .select({ apps: schema.invitations.apps })
      .from(schema.invitations)
      .where(eq(schema.invitations.id, id));
    return rows[0]?.apps;
  }

  it("moves every Fennec owner grant, revoked history included", async () => {
    const byId = await grants();
    expect(byId.get(grantIds.live)).toBe("admin");
    expect(byId.get(grantIds.revoked)).toBe("admin");
  });

  it("leaves the console's own owner role alone", async () => {
    // `management:owner` is Codefox Admin administering itself — the one place
    // `owner` is still a live role. A WHERE clause that missed `app = 'fennec'`
    // would demote every administrator of this console.
    expect((await grants()).get(grantIds.management)).toBe("owner");
    expect(await apps(inviteIds.management)).toEqual([{ app: "management", role: "owner" }]);
  });

  it("leaves other apps and other roles alone", async () => {
    const byId = await grants();
    expect(byId.get(grantIds.member)).toBe("member");
    expect(byId.get(grantIds.recall)).toBe("admin");
  });

  it("rewrites a pending invitation's jsonb in place, keeping its order", async () => {
    expect(await apps(inviteIds.fennec)).toEqual([{ app: "fennec", role: "admin" }]);
    expect(await apps(inviteIds.mixed)).toEqual([
      { app: "recall", role: "member" },
      { app: "fennec", role: "admin" },
      { app: "corsac", role: "admin" },
    ]);
  });

  it("does not null out an invitation that grants no apps", async () => {
    expect(await apps(inviteIds.empty)).toEqual([]);
  });

  it("is idempotent — a second run changes nothing", async () => {
    const before = { grants: await grants(), mixed: await apps(inviteIds.mixed), empty: await apps(inviteIds.empty) };
    await runMigration();
    expect(await grants()).toEqual(before.grants);
    expect(await apps(inviteIds.mixed)).toEqual(before.mixed);
    expect(await apps(inviteIds.empty)).toEqual(before.empty);
  });
});
