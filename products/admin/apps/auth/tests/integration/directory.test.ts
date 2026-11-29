import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DirectorySnapshot, DirectoryUser } from "@codefox/shared/directory/types.ts";
import { newId } from "@/common/ids";

/**
 * Directory sync against a real Postgres, through the real services: what a
 * sync writes, what it leaves alone, and that a second run writes nothing.
 *
 * The directory itself is injected (`deps.snapshot`) — the readers are tested
 * in packages/shared — and nothing here reaches the network: RECALL_ORIGIN is
 * set by setup.ts but no feed secret is, so the product push answers
 * `not_configured` until the provision block below injects both.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

const TENANT = "11111111-2222-3333-4444-555555555555";

describe("directory sync", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let dir: typeof import("@/modules/directory/service");
  let grants: typeof import("@/modules/grants/service");
  let identitiesSvc: typeof import("@/modules/identities/service");

  const orgId = newId("org");
  const homeProbeOrg = newId("org");
  const domain = `${orgId.replace("org_", "d")}.test`;
  const email = (local: string) => `${local}@${domain}`;
  let connectionId = "";
  let ruleId = "";
  const engineers = "grp-engineers";

  const user = (local: string, active = true): DirectoryUser => ({
    subject: `sub-${local}`,
    email: email(local),
    name: local.toUpperCase(),
    active,
  });

  function snapshot(users: DirectoryUser[], engineerSubjects: string[]): DirectorySnapshot {
    return {
      provider: "entra",
      tenantId: TENANT,
      verifiedDomains: [domain],
      users,
      groups: [{ id: engineers, name: "Engineers", memberSubjects: engineerSubjects }],
    };
  }

  async function identityByEmail(address: string) {
    const rows = await db.select().from(schema.identities).where(orm.eq(schema.identities.email, address));
    return rows;
  }

  async function liveGrants(identityId: string) {
    return db
      .select({ app: schema.appGrants.app, role: schema.appGrants.role, rule: schema.appGrants.directoryRuleId })
      .from(schema.appGrants)
      .where(orm.and(orm.eq(schema.appGrants.identityId, identityId), orm.isNull(schema.appGrants.revokedAt)));
  }

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    dir = await import("@/modules/directory/service");
    grants = await import("@/modules/grants/service");
    identitiesSvc = await import("@/modules/identities/service");

    await db.insert(schema.orgs).values([
      { id: orgId, name: "Acme", domain, kind: "client" },
      { id: homeProbeOrg, name: "Elsewhere", kind: "client" },
    ]);
    connectionId = await dir.connectDirectory(db, {
      orgId,
      provider: "entra",
      tenantId: TENANT,
      refreshToken: null,
      actorIdentityId: null,
    });
    // Seed the group list the rule editor reads, as a first sync would.
    await dir.applyDirectorySync(db, connectionId, null, { snapshot: snapshot([], []) });
    ruleId = await dir.addRule(db, { connectionId, groupExternalId: engineers, app: "recall", role: "member", actorIdentityId: null });
  });

  afterAll(async () => {
    await db.delete(schema.directoryConnections).where(orm.eq(schema.directoryConnections.orgId, orgId));
    await db.delete(schema.identities).where(orm.inArray(schema.identities.orgId, [orgId, homeProbeOrg]));
    await db.delete(schema.orgs).where(orm.inArray(schema.orgs.id, [orgId, homeProbeOrg]));
    // The pool is closed by the last block in this file.
  });

  it("creates people the rules grant to, with rule-sourced grants, and a second run is a no-op", async () => {
    const snap = snapshot([user("ada"), user("bob")], ["sub-ada"]);
    const first = await dir.applyDirectorySync(db, connectionId, null, { snapshot: snap });
    expect(first.error).toBeNull();
    expect(first.actions).toEqual([
      { kind: "create", email: email("ada"), name: "ADA", subject: "sub-ada" },
      { kind: "grant", email: email("ada"), app: "recall", role: "member" },
    ]);
    // bob matches no rule: not created.
    expect(await identityByEmail(email("bob"))).toHaveLength(0);

    const [ada] = await identityByEmail(email("ada"));
    expect(ada?.orgId).toBe(orgId);
    expect(ada?.lastLoginAt).toBeNull();
    expect(await liveGrants(ada!.id)).toEqual([{ app: "recall", role: "member", rule: ruleId }]);
    expect(first.invitations).toEqual([{ email: email("ada"), identityId: ada!.id, app: "recall", status: "not_configured" }]);

    const second = await dir.applyDirectorySync(db, connectionId, null, { snapshot: snap });
    expect(second.actions).toEqual([]);
    expect(second.invitations).toEqual([]);
  });

  it("matches a mixed-case directory address to the existing person — one person per email", async () => {
    await db.insert(schema.identities).values({ id: newId("idn"), email: email("cy"), orgId });
    const mixed = { ...user("cy"), email: `Cy@${domain.toUpperCase()}` };
    const report = await dir.applyDirectorySync(db, connectionId, null, {
      snapshot: snapshot([user("ada"), mixed], ["sub-ada", "sub-cy"]),
    });
    expect(report.actions.map((a) => a.kind)).toEqual(["link_subject", "grant"]);
    expect(await identityByEmail(email("cy"))).toHaveLength(1);
  });

  it("on removal from the group revokes only the rule's grant; a manual grant survives", async () => {
    const [ada] = await identityByEmail(email("ada"));
    await grants.grantApp(db, { identityId: ada!.id, app: "communications", role: "member", actorIdentityId: null });

    const report = await dir.applyDirectorySync(db, connectionId, null, {
      snapshot: snapshot([user("ada"), user("cy")], ["sub-cy"]),
    });
    expect(report.actions).toEqual([{ kind: "revoke", email: email("ada"), app: "recall" }]);
    expect(await liveGrants(ada!.id)).toEqual([{ app: "communications", role: "member", rule: null }]);
  });

  it("reactivates a person only when the directory was the one that suspended them", async () => {
    const [cy] = await identityByEmail(email("cy"));
    const disabled = await dir.applyDirectorySync(db, connectionId, null, {
      snapshot: snapshot([user("ada"), user("cy", false)], ["sub-cy"]),
    });
    expect(disabled.actions).toEqual([{ kind: "suspend", email: email("cy") }]);
    expect((await identityByEmail(email("cy")))[0]).toMatchObject({ status: "suspended", suspendedByDirectory: true });

    // Ada is suspended by hand; the directory still lists her as active.
    const [ada] = await identityByEmail(email("ada"));
    await identitiesSvc.setIdentityStatus(db, ada!.id, "suspended", null);

    const back = await dir.applyDirectorySync(db, connectionId, null, {
      snapshot: snapshot([user("ada"), user("cy")], ["sub-cy"]),
    });
    expect(back.actions).toEqual([
      { kind: "reactivate", email: email("cy") },
      { kind: "grant", email: email("cy"), app: "recall", role: "member" },
    ]);
    expect((await identityByEmail(email("cy")))[0]).toMatchObject({ status: "active", suspendedByDirectory: false });
    expect((await identityByEmail(email("ada")))[0]).toMatchObject({ status: "suspended", suspendedByDirectory: false });
    expect(cy).toBeDefined();
  });

  it("skips a home-org-only app for a client org, and leaves an address held in another org alone", async () => {
    await dir.addRule(db, { connectionId, groupExternalId: "*", app: "fennec", role: "member", actorIdentityId: null });
    await db.insert(schema.identities).values({ id: newId("idn"), email: email("dee"), orgId: homeProbeOrg });

    const report = await dir.applyDirectorySync(db, connectionId, null, {
      snapshot: snapshot([user("ada"), user("cy"), user("dee")], ["sub-cy", "sub-dee"]),
    });
    expect(report.actions.filter((a) => a.kind === "grant" && a.app === "fennec")).toEqual([]);
    expect(report.problems.map((p) => p.code)).toEqual(expect.arrayContaining(["cross_org_app", "email_in_other_org"]));
    const [dee] = await identityByEmail(email("dee"));
    expect(dee?.orgId).toBe(homeProbeOrg);
    expect(await liveGrants(dee!.id)).toEqual([]);
  });

  it("keeps a deleted rule's grants rule-sourced by moving them to another rule", async () => {
    const [cy] = await identityByEmail(email("cy"));
    const rules = await dir.listRules(db, connectionId);
    const fennecRule = rules.find((r) => r.app === "fennec")!;
    await dir.deleteRule(db, ruleId, null);
    expect(await liveGrants(cy!.id)).toEqual([{ app: "recall", role: "member", rule: fennecRule.id }]);

    // No rule gives recall now, so the next sync withdraws it.
    const report = await dir.applyDirectorySync(db, connectionId, null, {
      snapshot: snapshot([user("ada"), user("cy")], ["sub-cy"]),
    });
    expect(report.actions).toContainEqual({ kind: "revoke", email: email("cy"), app: "recall" });
  });

  it("never links, suspends or re-roles an agent, even when a directory user shares its address", async () => {
    // Inserted straight into this org so the directory reads it; the console
    // only ever makes agents in the home org, which is the same code path here.
    const foxId = newId("idn");
    await db.insert(schema.identities).values({ id: foxId, email: email("fox"), name: "Fox", orgId, kind: "agent" });

    const report = await dir.applyDirectorySync(db, connectionId, null, {
      snapshot: snapshot([user("ada"), user("cy"), user("fox", false)], ["sub-cy", "sub-fox"]),
    });
    expect(report.actions.filter((a) => a.email === email("fox"))).toEqual([]);
    expect(report.problems).toContainEqual({ code: "agent_identity", ref: email("fox"), detail: expect.any(String) });
    const [fox] = await identityByEmail(email("fox"));
    expect(fox).toMatchObject({ status: "active", kind: "agent" });
    expect(await db.select().from(schema.ssoLinks).where(orm.eq(schema.ssoLinks.identityId, foxId))).toEqual([]);
  });

  it("stores the Google refresh token sealed, never as given", async () => {
    const otherOrg = newId("org");
    await db.insert(schema.orgs).values({ id: otherOrg, name: "G", kind: "client" });
    const id = await dir.connectDirectory(db, {
      orgId: otherOrg,
      provider: "google",
      tenantId: "C0test",
      refreshToken: "1//plaintext-refresh",
      actorIdentityId: null,
    });
    const [row] = await db.select().from(schema.directoryConnections).where(orm.eq(schema.directoryConnections.id, id));
    expect(row?.credentialEncrypted).toBeTruthy();
    expect(row?.credentialEncrypted).not.toContain("plaintext-refresh");

    await expect(
      dir.connectDirectory(db, { orgId: otherOrg, provider: "google", tenantId: "C0test", refreshToken: "x", actorIdentityId: null }),
    ).rejects.toMatchObject({ code: "already_connected" });

    await dir.disconnectDirectory(db, id, null);
    const [gone] = await db.select().from(schema.directoryConnections).where(orm.eq(schema.directoryConnections.id, id));
    expect(gone).toMatchObject({ credentialEncrypted: null, keyVersion: null });
    expect(gone?.disconnectedAt).toBeInstanceOf(Date);

    await db.delete(schema.directoryConnections).where(orm.eq(schema.directoryConnections.orgId, otherOrg));
    await db.delete(schema.orgs).where(orm.eq(schema.orgs.id, otherOrg));
  });
});

describe("inviteIntoProduct after a grant", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let provision: typeof import("@/modules/provision/service");
  let grants: typeof import("@/modules/grants/service");
  const orgId = newId("org");
  const identityId = newId("idn");

  beforeAll(async () => {
    process.env.FEED_SECRET_RECALL = "r".repeat(40);
    (await import("@/config/env")).resetEnvCacheForTests();
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    provision = await import("@/modules/provision/service");
    grants = await import("@/modules/grants/service");
    await db.insert(schema.orgs).values({ id: orgId, name: "P", kind: "client" });
    await db.insert(schema.identities).values({ id: identityId, email: `${identityId}@p.test`, orgId });
    await grants.grantApp(db, { identityId, app: "recall", role: "member", actorIdentityId: null });
  });

  afterAll(async () => {
    delete process.env.FEED_SECRET_RECALL;
    (await import("@/config/env")).resetEnvCacheForTests();
    await db.delete(schema.identities).where(orm.eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(orm.eq(schema.orgs.id, orgId));
    await (await import("@/db/client")).sql.end();
  });

  const live = () =>
    db
      .select({ id: schema.appGrants.id })
      .from(schema.appGrants)
      .where(orm.and(orm.eq(schema.appGrants.identityId, identityId), orm.isNull(schema.appGrants.revokedAt)));

  it("answers not_supported on a 404 and unreachable on a timeout, and the grant stays committed", async () => {
    const notFound = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    expect(await provision.inviteIntoProduct(db, identityId, "recall", { fetchImpl: notFound })).toEqual({
      app: "recall",
      status: "not_supported",
    });
    const slow = (async () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    }) as unknown as typeof fetch;
    expect((await provision.inviteIntoProduct(db, identityId, "recall", { fetchImpl: slow })).status).toBe("unreachable");
    expect(await live()).toHaveLength(1);
  });

  it("links the product's account on exists, and sends nothing once linked", async () => {
    const exists = (async () =>
      new Response(JSON.stringify({ status: "exists", externalUserId: "usr_recall_1" }), { status: 200 })) as unknown as typeof fetch;
    expect((await provision.inviteIntoProduct(db, identityId, "recall", { fetchImpl: exists })).status).toBe("linked");
    const [link] = await db.select().from(schema.appIdentities).where(orm.eq(schema.appIdentities.identityId, identityId));
    expect(link?.externalUserId).toBe("usr_recall_1");

    const never = (async () => {
      throw new Error("must not be called");
    }) as unknown as typeof fetch;
    expect((await provision.inviteIntoProduct(db, identityId, "recall", { fetchImpl: never })).status).toBe("already_linked");
  });
});
