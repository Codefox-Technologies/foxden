import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

describe("Admin always retains an active human owner", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let grants: typeof import("@/modules/grants/service");
  let people: typeof import("@/modules/identities/service");
  let home: string;
  let createdHome = false;
  const ids: string[] = [];
  const clientOrgs: string[] = [];

  async function owner() {
    const id = newId("idn");
    ids.push(id);
    await sql`insert into identities (id,email,org_id) values (${id}, ${id + '@owners.test'}, ${home})`;
    await grants.grantApp(db, { identityId: id, app: "management", role: "owner", actorIdentityId: null });
    return id;
  }
  const demote = (id: string) => grants.setAppRole(db, { identityId: id, app: "management", role: "member", actorIdentityId: id });
  const revoke = (id: string) => grants.revokeApp(db, { identityId: id, app: "management", reason: "grant_revoked", actorIdentityId: id });
  const activeOwners = () => sql`select i.id from identities i join app_grants g on g.identity_id=i.id
    where g.app='management' and g.role='owner' and g.revoked_at is null and i.status='active' and i.kind='person'`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    grants = await import("@/modules/grants/service");
    people = await import("@/modules/identities/service");
    expect(await activeOwners(), "Use a disposable test database with no existing owners").toHaveLength(0);
    const [org] = await sql`select id from orgs where kind='home'`;
    home = org?.id ?? newId("org");
    if (!org) {
      createdHome = true;
      await sql`insert into orgs(id,name,kind) values (${home}, 'Owner guard test', 'home')`;
    }
  });
  afterEach(async () => {
    for (const id of ids.splice(0)) await sql`delete from identities where id=${id}`;
    for (const id of clientOrgs.splice(0)) await sql`delete from orgs where id=${id}`;
  });
  afterAll(async () => {
    if (createdHome) await sql`delete from orgs where id=${home}`;
    await sql.end();
  });

  for (const [name, remove] of [
    ["demotion", demote],
    ["revocation", revoke],
    ["bulk revocation", (id: string) => grants.revokeAllForIdentity(db, id, "identity_suspended", null)],
    ["directory suspension", (id: string) => people.setIdentityStatus(db, id, "suspended", null, { byDirectory: true })],
  ] as const) {
    it(`refuses the last owner's ${name} without changing the grant, feed or status`, async () => {
      const id = await owner();
      const before = await sql`select id from access_events where identity_id=${id}`;
      await expect(remove(id)).rejects.toMatchObject({ code: "last_management_owner" });
      expect(await activeOwners()).toEqual([{ id }]);
      expect(await sql`select id from access_events where identity_id=${id}`).toEqual(before);
      expect((await sql`select status from identities where id=${id}`)[0]!.status).toBe("active");
    });
  }

  it("refuses moving the last owner to another organization", async () => {
    const id = await owner();
    const client = newId("org"); clientOrgs.push(client);
    await sql`insert into orgs(id,name,kind) values (${client}, 'Client', 'client')`;
    await expect(people.moveIdentityToOrg(db, id, client, null)).rejects.toMatchObject({ code: "last_management_owner" });
    expect((await sql`select org_id from identities where id=${id}`)[0]!.org_id).toBe(home);
  });

  it("does not count an inactive owner as a way back in", async () => {
    const id = await owner();
    const inactive = await owner();
    await sql`update identities set status='suspended' where id=${inactive}`;
    await expect(demote(id)).rejects.toMatchObject({ code: "last_management_owner" });
  });

  it("permits a handoff when another active owner remains", async () => {
    const first = await owner(); const second = await owner();
    await expect(demote(first)).resolves.toMatchObject({ outcome: "role_changed" });
    expect(await activeOwners()).toEqual([{ id: second }]);
  });

  for (const [name, removeSecond] of [
    ["demotion versus revocation", revoke],
    ["demotion versus suspension", (id: string) => people.setIdentityStatus(db, id, "suspended", null)],
  ] as const) {
    it(`serializes ${name} so concurrent removals leave one owner`, async () => {
      const first = await owner(); const second = await owner();
      const outcomes = await Promise.allSettled([demote(first), removeSecond(second)]);
      expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
      expect(outcomes.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "last_management_owner" } });
      expect(await activeOwners()).toHaveLength(1);
    });
  }
});
