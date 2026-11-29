import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * The Owner can manage every product (`modules/grants/owner-rule.ts`), against a real database: what an Owner is
 * given, that it is each product's own word and never the internal tool's, that it cannot be lowered while they are
 * an Owner, and that an Owner from before the rule keeps what they had until an Owner applies it.
 *
 * Requires migrations already applied to TEST_DATABASE_URL. The connected products are the origins
 * `tests/integration/setup.ts` sets.
 */

const tag = () => randomBytes(4).toString("hex");
const PRODUCTS = ["cape", "communications", "corsac", "fennec", "pampas", "recall"];

describe("an Owner manages every connected product", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let grants: typeof import("@/modules/grants/service");
  let email: typeof import("@/modules/signin/email");
  let home: string;
  let createdHome = false;
  const ids: string[] = [];

  async function person(): Promise<string> {
    const id = newId("idn");
    ids.push(id);
    await sql`insert into identities (id,email,org_id) values (${id}, ${`${tag()}@owner-rule.test`}, ${home})`;
    return id;
  }
  async function owner(): Promise<string> {
    const id = await person();
    await grants.grantApp(db, { identityId: id, app: "management", role: "owner", actorIdentityId: null });
    return id;
  }
  const held = async (id: string) =>
    Object.fromEntries((await grants.grantsForIdentity(db, id)).map((grant) => [grant.app, grant.role]));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    grants = await import("@/modules/grants/service");
    email = await import("@/modules/signin/email");
    const [org] = await sql`select id from orgs where kind='home'`;
    home = org?.id ?? newId("org");
    if (!org) {
      createdHome = true;
      await sql`insert into orgs(id,name,kind) values (${home}, 'Owner rule test', 'home')`;
    }
  });
  afterEach(async () => {
    // The last-owner rule refuses nothing here: the rows go, and their grants with them.
    for (const id of ids.splice(0)) await sql`delete from identities where id=${id}`;
  });
  afterAll(async () => {
    if (createdHome) await sql`delete from orgs where id=${home}`;
    await sql.end();
  });

  it("gives an Owner every connected product in the product's own word, and not the internal tool", async () => {
    const id = await owner();
    expect((await grants.ownerManagesProducts(db, { identityId: id, actorIdentityId: null })).sort()).toEqual(PRODUCTS);
    const now = await held(id);
    for (const app of PRODUCTS) expect(now[app], app).toBe("admin");
    expect(now.management).toBe("owner");
    // Pulse is Codefox's own delivery tool: an Owner is admitted to it by hand, like anybody.
    expect(now.pulse).toBeUndefined();
  });

  it("changes nothing the second time, and writes one feed row a product", async () => {
    const id = await owner();
    await grants.ownerManagesProducts(db, { identityId: id, actorIdentityId: null });
    const before = await sql`select id from access_events where identity_id=${id}`;
    expect(await grants.ownerManagesProducts(db, { identityId: id, actorIdentityId: null })).toEqual([]);
    expect(await sql`select id from access_events where identity_id=${id}`).toEqual(before);
    expect(before).toHaveLength(PRODUCTS.length + 1);
  });

  it("raises a level an Owner held below can manage, and leaves a Fennec team lead nothing lower", async () => {
    const id = await person();
    await grants.grantApp(db, { identityId: id, app: "fennec", role: "manager", actorIdentityId: null });
    await grants.grantApp(db, { identityId: id, app: "corsac", role: "member", actorIdentityId: null });
    await grants.grantApp(db, { identityId: id, app: "management", role: "owner", actorIdentityId: null });
    await grants.ownerManagesProducts(db, { identityId: id, actorIdentityId: null });
    expect(await held(id)).toMatchObject({ fennec: "admin", corsac: "admin" });
  });

  it("gives nothing to somebody who is not an Owner: view only is not the rule", async () => {
    const id = await person();
    await grants.grantApp(db, { identityId: id, app: "management", role: "member", actorIdentityId: null });
    expect(await grants.ownerManagesProducts(db, { identityId: id, actorIdentityId: null })).toEqual([]);
    expect(await held(id)).toEqual({ management: "member" });
    expect(await grants.ownerManagesProducts(db, { identityId: await person(), actorIdentityId: null })).toEqual([]);
  });

  it("refuses to lower or remove an Owner's product, and says to change Admin first", async () => {
    const id = await owner();
    await grants.ownerManagesProducts(db, { identityId: id, actorIdentityId: null });
    const before = await sql`select id from access_events where identity_id=${id}`;
    await expect(grants.setAppRole(db, { identityId: id, app: "fennec", role: "member", actorIdentityId: null }))
      .rejects.toMatchObject({ code: "owner_manages_every_product" });
    await expect(grants.revokeApp(db, { identityId: id, app: "corsac", reason: "grant_revoked", actorIdentityId: null }))
      .rejects.toMatchObject({ code: "owner_manages_every_product" });
    expect(await held(id)).toMatchObject({ fennec: "admin", corsac: "admin" });
    expect(await sql`select id from access_events where identity_id=${id}`).toEqual(before);
  });

  it("lets a former Owner's products be changed like anybody's, and takes none of them away", async () => {
    const stays = await owner();
    const id = await owner();
    await grants.ownerManagesProducts(db, { identityId: id, actorIdentityId: stays });
    await grants.setAppRole(db, { identityId: id, app: "management", role: "member", actorIdentityId: stays });
    expect(await held(id)).toMatchObject({ fennec: "admin", cape: "admin", management: "member" });
    await grants.setAppRole(db, { identityId: id, app: "fennec", role: "member", actorIdentityId: stays });
    await grants.revokeApp(db, { identityId: id, app: "cape", reason: "grant_revoked", actorIdentityId: stays });
    const now = await held(id);
    expect(now.fennec).toBe("member");
    expect(now.cape).toBeUndefined();
  });

  it("still suspends an Owner: every product goes with the rest", async () => {
    const stays = await owner();
    const id = await owner();
    await grants.ownerManagesProducts(db, { identityId: id, actorIdentityId: stays });
    await grants.revokeAllForIdentity(db, id, "identity_suspended", stays);
    expect(await held(id)).toEqual({});
  });

  it("leaves an Owner from before the rule as they were at sign-in, and names them until an Owner applies it", async () => {
    const id = await owner();
    await grants.grantApp(db, { identityId: id, app: "corsac", role: "member", actorIdentityId: null });
    const [row] = await sql`select email from identities where id=${id}`;
    expect(await email.signInWithEmail(db, row!.email)).toMatchObject({ ok: true, role: "owner" });
    expect(await held(id)).toEqual({ management: "owner", corsac: "member" });

    const behind = (await grants.ownersBehind(db)).find((entry) => entry.identityId === id);
    expect(behind?.missing.sort()).toEqual(PRODUCTS);
    await grants.ownerManagesProducts(db, { identityId: id, actorIdentityId: id });
    expect((await grants.ownersBehind(db)).some((entry) => entry.identityId === id)).toBe(false);
  });

  it("says whether the console has an Owner, counting only an active person", async () => {
    expect(await grants.activeOwnerExists(db)).toBe(false);
    const id = await owner();
    expect(await grants.activeOwnerExists(db)).toBe(true);
    await sql`update identities set status='suspended' where id=${id}`;
    expect(await grants.activeOwnerExists(db)).toBe(false);
  });
});
