import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Fennec's three grant words end to end against a real database: what Admin
 * stores, what the sign-in assertion floor hands Fennec as `app_role`, and what
 * the access feed carries for `grantedRoles()` — for admin, manager and member,
 * through a role change and a revocation. Plus the two refusals that must not
 * loosen with a third word: a client-org identity never holds fennec, and an
 * agent is only ever a member.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

const tag = () => randomBytes(4).toString("hex");

describe("Fennec roles through grant, assertion and feed", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let grants: typeof import("@/modules/grants/service");
  let issuance: typeof import("@/modules/oidc/issuance");
  let feed: typeof import("@/modules/feed/service");

  const createdOrgIds: string[] = [];
  const createdIdentityIds: string[] = [];
  let homeOrgId: string;
  let clientOrgId: string;
  let ownerId: string;

  async function identity(orgId: string, kind: "person" | "agent" = "person") {
    const id = newId("idn");
    createdIdentityIds.push(id);
    await db.insert(schema.identities).values({ id, email: `${kind}-${tag()}@fennec-roles.test`, name: "Test", orgId, kind });
    return id;
  }

  /** The role the feed's newest entry for this person says, as Fennec folds it. */
  async function feedRole(identityId: string) {
    const page = await feed.readFeed(db, {
      app: "fennec",
      since: "00000000000000000000",
      kinds: ["granted", "revoked"],
      limit: 10_000,
    });
    const last = page.entries.filter((e) => e.identityId === identityId).at(-1);
    return last?.kind === "granted" ? last.role : last?.kind;
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    grants = await import("@/modules/grants/service");
    issuance = await import("@/modules/oidc/issuance");
    feed = await import("@/modules/feed/service");

    const [home] = await db.select({ id: schema.orgs.id }).from(schema.orgs).where(orm.eq(schema.orgs.kind, "home"));
    if (home) {
      homeOrgId = home.id;
    } else {
      homeOrgId = newId("org");
      createdOrgIds.push(homeOrgId);
      await db.insert(schema.orgs).values({ id: homeOrgId, name: "Codefox", kind: "home" });
    }
    clientOrgId = newId("org");
    createdOrgIds.push(clientOrgId);
    await db.insert(schema.orgs).values({ id: clientOrgId, name: "Client", kind: "client" });
    ownerId = await identity(homeOrgId);
  });

  afterAll(async () => {
    for (const id of [...createdIdentityIds].reverse()) {
      await db.delete(schema.identities).where(orm.eq(schema.identities.id, id));
    }
    for (const id of createdOrgIds) {
      await db.delete(schema.orgs).where(orm.eq(schema.orgs.id, id));
    }
    await sql.end();
  });

  for (const role of ["admin", "manager", "member"] as const) {
    it(`grants fennec:${role}, and the assertion and the feed both carry it verbatim`, async () => {
      const person = await identity(homeOrgId);
      await grants.linkAppIdentity(db, { identityId: person, app: "fennec", externalUserId: `usr_${tag()}` });
      expect(await grants.setAppRole(db, { identityId: person, app: "fennec", role, actorIdentityId: ownerId })).toEqual({
        outcome: "granted",
        previousRole: null,
      });

      const floor = await issuance.assertIssuanceFloor(db, person, "fennec");
      expect(floor).toMatchObject({ ok: true, role });
      expect(await feedRole(person)).toBe(role);
    });
  }

  it("changes member → manager → admin as revoke/grant pairs, then revokes", async () => {
    const person = await identity(homeOrgId);
    await grants.linkAppIdentity(db, { identityId: person, app: "fennec", externalUserId: `usr_${tag()}` });
    await grants.grantApp(db, { identityId: person, app: "fennec", role: "member", actorIdentityId: ownerId });

    expect(await grants.setAppRole(db, { identityId: person, app: "fennec", role: "manager", actorIdentityId: ownerId })).toEqual({
      outcome: "role_changed",
      previousRole: "member",
    });
    expect(await issuance.assertIssuanceFloor(db, person, "fennec")).toMatchObject({ ok: true, role: "manager" });
    expect(await feedRole(person)).toBe("manager");

    await grants.setAppRole(db, { identityId: person, app: "fennec", role: "admin", actorIdentityId: ownerId });
    expect(await issuance.assertIssuanceFloor(db, person, "fennec")).toMatchObject({ ok: true, role: "admin" });

    const audit = await db
      .select({ before: schema.auditLog.before, after: schema.auditLog.after })
      .from(schema.auditLog)
      .where(orm.and(orm.eq(schema.auditLog.action, "grant.role_changed"), orm.sql`${schema.auditLog.after}->>'identityId' = ${person}`));
    expect(audit.map((a) => [(a.before as { role: string }).role, (a.after as { role: string }).role])).toEqual(
      expect.arrayContaining([["member", "manager"], ["manager", "admin"]]),
    );

    await grants.revokeApp(db, { identityId: person, app: "fennec", reason: "grant_revoked", actorIdentityId: ownerId });
    expect(await issuance.assertIssuanceFloor(db, person, "fennec")).toEqual({ ok: false, code: "no_grant" });
    expect(await feedRole(person)).toBe("revoked");
  });

  it("refuses a word outside Fennec's vocabulary rather than mapping it", async () => {
    const person = await identity(homeOrgId);
    await expect(
      grants.setAppRole(db, { identityId: person, app: "fennec", role: "owner", actorIdentityId: ownerId }),
    ).rejects.toMatchObject({ code: "role_not_in_app_vocabulary" });
    // manager is Fennec's word, not the suite's.
    await expect(
      grants.setAppRole(db, { identityId: person, app: "recall", role: "manager", actorIdentityId: ownerId }),
    ).rejects.toMatchObject({ code: "role_not_in_app_vocabulary" });
  });

  it("attack: a client-org identity cannot be made a Fennec manager (total access to our CRM)", async () => {
    const outsider = await identity(clientOrgId);
    for (const role of ["admin", "manager", "member"]) {
      await expect(
        grants.setAppRole(db, { identityId: outsider, app: "fennec", role, actorIdentityId: ownerId }),
      ).rejects.toMatchObject({ code: "app_not_grantable_to_org" });
    }
  });

  it("attack: an agent cannot be a Fennec manager or admin, only a member", async () => {
    const agent = await identity(homeOrgId, "agent");
    for (const role of ["admin", "manager"]) {
      await expect(
        grants.setAppRole(db, { identityId: agent, app: "fennec", role, actorIdentityId: ownerId }),
      ).rejects.toMatchObject({ code: "agent_member_only" });
    }
    await grants.setAppRole(db, { identityId: agent, app: "fennec", role: "member", actorIdentityId: ownerId });
    await expect(
      grants.setAppRole(db, { identityId: agent, app: "fennec", role: "manager", actorIdentityId: ownerId }),
    ).rejects.toMatchObject({ code: "agent_member_only" });
  });
});
