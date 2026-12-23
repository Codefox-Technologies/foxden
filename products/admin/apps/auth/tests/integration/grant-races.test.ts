import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql as q } from "drizzle-orm";
import { newId } from "@/common/ids";

// Env is first parsed after this line: the bootstrap test below signs this address in.
const BOOTSTRAP = `bootstrap-${randomBytes(3).toString("hex")}@races.test`;
process.env.BOOTSTRAP_ADMIN_EMAIL = BOOTSTRAP;

/**
 * Each test holds a grant's transaction open while the suspension runs: the suspension must wait for the grant
 * and revoke it, or the grant must see the suspension and be refused. A live grant left on a suspended
 * identity or org is the attack.
 */
describe("grants racing a suspension", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let grants: typeof import("@/modules/grants/service");
  let identitiesSvc: typeof import("@/modules/identities/service");
  let orgsSvc: typeof import("@/modules/orgs/service");
  const orgIds: string[] = [];
  const identityIds: string[] = [];

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  async function person(orgId: string, email = `p-${randomBytes(4).toString("hex")}@races.test`) {
    const id = newId("idn");
    identityIds.push(id);
    await sql`insert into identities (id, email, org_id) values (${id}, ${email}, ${orgId})`;
    return id;
  }

  async function clientOrg() {
    const id = newId("org");
    orgIds.push(id);
    await sql`insert into orgs (id, name, kind) values (${id}, 'Race test', 'client')`;
    return id;
  }

  const liveGrants = (identityId: string) =>
    sql`select app from app_grants where identity_id = ${identityId} and revoked_at is null`;

  async function grantHeldOpenDuring(identityId: string, during: () => Promise<unknown>) {
    let started!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await grants.grantApp(tx, { identityId, app: "recall", role: "member", actorIdentityId: null });
      started = during().catch((error: unknown) => error);
      await pause(300);
    });
    return started;
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    grants = await import("@/modules/grants/service");
    identitiesSvc = await import("@/modules/identities/service");
    orgsSvc = await import("@/modules/orgs/service");
  });

  afterAll(async () => {
    for (const id of identityIds) {
      await sql`delete from access_events where identity_id = ${id}`;
      await sql`delete from app_grants where identity_id = ${id}`;
      await sql`delete from identities where id = ${id}`;
    }
    for (const id of orgIds) {
      await sql`delete from audit_log where entity_id = ${id}`;
      await sql`delete from orgs where id = ${id}`;
    }
    await sql.end();
  });

  it("attack: a grant committing during a person's suspension does not survive it", async () => {
    const id = await person(await clientOrg());
    expect(await grantHeldOpenDuring(id, () => identitiesSvc.setIdentityStatus(db, id, "suspended", null))).toMatchObject({
      revokedApps: ["recall"],
    });

    const [row] = await sql`select status from identities where id = ${id}`;
    expect(row?.status).toBe("suspended");
    expect(await liveGrants(id)).toHaveLength(0);
    // The revocation is on the feed, so the product drops them too.
    expect(await sql`select 1 from access_events where identity_id = ${id} and kind = 'revoked' and app = 'recall'`).toHaveLength(1);
  });

  it("refuses a grant that starts while a suspension is in flight", async () => {
    const id = await person(await clientOrg());
    let refused: unknown;
    await db.transaction(async (tx) => {
      await tx.execute(q`select id from identities where id = ${id} for update`);
      refused = grants.grantApp(db, { identityId: id, app: "recall", role: "member", actorIdentityId: null }).catch((e: unknown) => e);
      await pause(200);
      await tx.execute(q`update identities set status = 'suspended' where id = ${id}`);
    });
    expect(await refused).toMatchObject({ code: "identity_suspended" });
    expect(await liveGrants(id)).toHaveLength(0);
  });

  it("makes one Owner of two simultaneous first sign-ins at the bootstrap address, and signs both in", async () => {
    expect(
      await sql`select 1 from app_grants where app = 'management' and revoked_at is null`,
      "Use a disposable test database with no management grants",
    ).toHaveLength(0);
    const hadHome = (await sql`select 1 from orgs where kind = 'home'`).length > 0;
    const home = await orgsSvc.ensureHomeOrg(db, "races.test");
    if (!hadHome) orgIds.push(home.id);
    const id = await person(home.id, BOOTSTRAP);
    const { signInWithEmail } = await import("@/modules/signin/email");

    const results = await Promise.all([signInWithEmail(db, BOOTSTRAP), signInWithEmail(db, BOOTSTRAP)]);

    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(results.filter((r) => r.ok && r.bootstrapped)).toHaveLength(1);
    expect(await sql`select 1 from app_grants where identity_id = ${id} and app = 'management' and revoked_at is null`).toHaveLength(1);
  });
});
