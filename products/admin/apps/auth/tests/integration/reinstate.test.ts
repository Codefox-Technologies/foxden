import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Gives back what that suspension took and nothing else: not a product taken away by hand before it, not what
 * an earlier suspension took, and nothing at all unless it was asked for.
 */
describe("what a reinstatement gives back", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let grants: typeof import("@/modules/grants/service");
  let identitiesSvc: typeof import("@/modules/identities/service");
  const identityIds: string[] = [];
  let orgId: string;
  let madeOrg = false;

  async function person() {
    const id = newId("idn");
    identityIds.push(id);
    await sql`insert into identities (id, email, org_id) values (${id}, ${`p-${randomBytes(4).toString("hex")}@reinstate.test`}, ${orgId})`;
    return id;
  }
  const live = async (identityId: string) =>
    (await sql<{ app: string; role: string }[]>`select app, role from app_grants where identity_id = ${identityId} and revoked_at is null`).map((g) => `${g.app}:${g.role}`).sort();
  const grant = (identityId: string, app: "recall" | "fennec" | "corsac", role: string) => grants.grantApp(db, { identityId, app, role, actorIdentityId: null });

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    grants = await import("@/modules/grants/service");
    identitiesSvc = await import("@/modules/identities/service");
    // The products are granted inside the home organization only.
    const [home] = await sql<{ id: string }[]>`select id from orgs where kind = 'home'`;
    orgId = home?.id ?? newId("org");
    if (!home) {
      madeOrg = true;
      await sql`insert into orgs (id, name, kind) values (${orgId}, 'Reinstate test', 'home')`;
    }
  });

  afterAll(async () => {
    for (const id of identityIds) {
      await sql`delete from access_events where identity_id = ${id}`;
      await sql`delete from app_grants where identity_id = ${id}`;
      await sql`delete from audit_log where entity_id = ${id}`;
      await sql`delete from identities where id = ${id}`;
    }
    if (madeOrg) await sql`delete from orgs where id = ${orgId}`;
  });

  it("gives back the levels the suspension took, and tells each product", async () => {
    const id = await person();
    await grant(id, "recall", "admin");
    await grant(id, "fennec", "member");
    await identitiesSvc.setIdentityStatus(db, id, "suspended", null);
    expect(await live(id)).toEqual([]);

    const result = await identitiesSvc.setIdentityStatus(db, id, "active", null, { giveBack: true });
    expect(result.givenBack.sort()).toEqual(["fennec", "recall"]);
    expect(await live(id)).toEqual(["fennec:member", "recall:admin"]);
    // The feed's latest word for each product is a grant again, which is what switches them back on there.
    const latest = await sql<{ app: string; kind: string }[]>`
      select distinct on (app) app, kind from access_events where identity_id = ${id} order by app, id desc`;
    expect(latest.map((e) => `${e.app}:${e.kind}`).sort()).toEqual(["fennec:granted", "recall:granted"]);
  });

  it("does not give back what was taken away by hand before the suspension, or by an earlier one", async () => {
    const id = await person();
    await grant(id, "corsac", "member");
    await grants.revokeApp(db, { identityId: id, app: "corsac", reason: "grant_revoked", actorIdentityId: null });
    await grant(id, "recall", "member");
    await identitiesSvc.setIdentityStatus(db, id, "suspended", null);
    // Reinstated without the give-back, given something else, suspended again: only the second suspension counts.
    await identitiesSvc.setIdentityStatus(db, id, "active", null);
    expect(await live(id)).toEqual([]);
    await grant(id, "fennec", "member");
    await identitiesSvc.setIdentityStatus(db, id, "suspended", null);

    expect((await grants.takenBySuspension(db, id)).map((g) => g.app)).toEqual(["fennec"]);
    await identitiesSvc.setIdentityStatus(db, id, "active", null, { giveBack: true });
    expect(await live(id)).toEqual(["fennec:member"]);
  });

  it("gives nothing back unless asked, and nothing to somebody who was not suspended", async () => {
    const id = await person();
    await grant(id, "recall", "member");
    await identitiesSvc.setIdentityStatus(db, id, "suspended", null);
    expect(await identitiesSvc.setIdentityStatus(db, id, "active", null)).toMatchObject({ givenBack: [] });
    expect(await live(id)).toEqual([]);
    // Already active: a second "reinstate" with the box ticked is not a way to bring old access back.
    expect(await identitiesSvc.setIdentityStatus(db, id, "active", null, { giveBack: true })).toMatchObject({ givenBack: [] });
    expect(await live(id)).toEqual([]);
  });
});

/**
 * The feed's mark keeps every product from acting on people suspended before it until an Owner says so, and
 * that word is a new removal after the mark, nothing deleted.
 */
describe("people removed before the mark", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let earlier: typeof import("@/modules/earlier-removals/service");
  let feed: typeof import("@/modules/feed/service");
  const ids = { old: newId("idn"), back: newId("idn"), fresh: newId("idn") };
  let mark: string;
  let madeOrg: string | null = null;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    earlier = await import("@/modules/earlier-removals/service");
    feed = await import("@/modules/feed/service");
    const grants = await import("@/modules/grants/service");
    const identitiesSvc = await import("@/modules/identities/service");
    const [home] = await sql<{ id: string }[]>`select id from orgs where kind = 'home'`;
    const orgId = home?.id ?? newId("org");
    if (!home) {
      madeOrg = orgId;
      await sql`insert into orgs (id, name, kind) values (${orgId}, 'Earlier removals test', 'home')`;
    }
    for (const id of Object.values(ids)) {
      await sql`insert into identities (id, email, org_id) values (${id}, ${`${id}@earlier.test`}, ${orgId})`;
      await sql`insert into app_identities (id, identity_id, app, external_user_id) values (${newId("aid")}, ${id}, 'recall', ${`usr_${id}`})`;
      await grants.grantApp(db, { identityId: id, app: "recall", role: "member", actorIdentityId: null });
    }
    // Two suspended before the mark, one of them reinstated with access since; one suspended after it.
    await identitiesSvc.setIdentityStatus(db, ids.old, "suspended", null);
    await identitiesSvc.setIdentityStatus(db, ids.back, "suspended", null);
    mark = (await sql<{ mark: string }[]>`select max(cursor)::text as mark from access_events`)[0]!.mark;
    await sql`update feed_marks set cursor = ${mark}::bigint where key = 'switch_off_after'`;
    await identitiesSvc.setIdentityStatus(db, ids.back, "active", null, { giveBack: true });
    await identitiesSvc.setIdentityStatus(db, ids.fresh, "suspended", null);
  });

  afterAll(async () => {
    for (const id of Object.values(ids)) {
      await sql`delete from access_events where identity_id = ${id}`;
      await sql`delete from app_grants where identity_id = ${id}`;
      await sql`delete from app_identities where identity_id = ${id}`;
      await sql`delete from audit_log where entity_id = ${id}`;
      await sql`delete from identities where id = ${id}`;
    }
    if (madeOrg) await sql`delete from orgs where id = ${madeOrg}`;
    await sql.end();
  });

  const listed = async () => (await earlier.earlierRemovals(db)).filter((p) => Object.values(ids).includes(p.identityId)).map((p) => p.identityId);
  const latest = async (id: string) => (await sql<{ kind: string; after: boolean }[]>`
    select kind, cursor > ${mark}::bigint as after from access_events where identity_id = ${id} order by cursor desc limit 1`)[0];

  it("lists only who was removed before the mark and is still removed, and the feed carries the mark", async () => {
    expect(await listed()).toEqual([ids.old]);
    expect(await latest(ids.old)).toEqual({ kind: "revoked", after: false });
    const page = await feed.readFeed(db, { app: "recall", since: "0".repeat(20), kinds: ["granted", "revoked"], limit: 5 });
    expect(BigInt(page.switchOffAfter!)).toBe(BigInt(mark));
  });

  it("an Owner's word writes the removal again after the mark, once, and deletes nothing", async () => {
    const before = (await sql`select count(*)::int as n from access_events where identity_id = ${ids.old}`)[0]!.n as number;
    expect(await earlier.switchOffEarlierRemovals(db, { identityIds: [ids.old, ids.back], actorIdentityId: ids.fresh })).toBe(1);
    expect(await latest(ids.old)).toEqual({ kind: "revoked", after: true });
    // The one given access back is not removed again, and everything written before is still there.
    expect(await latest(ids.back)).toMatchObject({ kind: "granted" });
    expect((await sql`select count(*)::int as n from access_events where identity_id = ${ids.old}`)[0]!.n).toBe(before + 1);
    expect(await listed()).toEqual([]);
    expect(await earlier.switchOffEarlierRemovals(db, { identityIds: "all", actorIdentityId: ids.fresh })).toBeGreaterThanOrEqual(0);
    expect((await sql`select count(*)::int as n from access_events where identity_id = ${ids.old}`)[0]!.n).toBe(before + 1);
  });
});
