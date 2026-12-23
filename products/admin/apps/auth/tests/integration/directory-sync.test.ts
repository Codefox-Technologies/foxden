import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DirectorySnapshot } from "@codefox/shared/directory/types.ts";
import { newId } from "@/common/ids";

vi.mock("server-only", () => ({}));

/** Nothing is written before the plan somebody saw is the plan applied, and no sync can suspend the last Owner. */

const tag = () => randomBytes(4).toString("hex");
const DOMAIN = `${tag()}.directory.test`;

describe("a directory sync", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let directory: typeof import("@/modules/directory/service");
  let grants: typeof import("@/modules/grants/service");
  let home: string;
  let createdHome = false;
  const ids: string[] = [];
  let connection: string;

  const has = (...names: string[]): { snapshot: DirectorySnapshot; fetchImpl: typeof fetch } => ({
    snapshot: {
      provider: "entra",
      tenantId: `tenant-${DOMAIN}`,
      verifiedDomains: [DOMAIN],
      users: names.map((name) => ({ subject: `sub-${name}`, email: `${name}@${DOMAIN}`, name, active: true })),
      groups: [],
    },
    // No product is asked for real.
    fetchImpl: async () => new Response(null, { status: 404 }),
  });
  async function person(name: string): Promise<string> {
    const id = newId("idn");
    ids.push(id);
    await sql`insert into identities (id,email,org_id) values (${id}, ${`${name}@${DOMAIN}`}, ${home})`;
    await sql`insert into sso_links (id,identity_id,provider,subject) values (${newId("sso")}, ${id}, 'entra', ${`sub-${name}`})`;
    return id;
  }
  const status = async (id: string) => (await sql`select status from identities where id=${id}`)[0]?.status;
  const here = async () => (await sql`select email from identities where email like ${`%@${DOMAIN}`}`).map((row) => row.email);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    directory = await import("@/modules/directory/service");
    grants = await import("@/modules/grants/service");
    const [org] = await sql`select id from orgs where kind='home'`;
    home = org?.id ?? newId("org");
    if (!org) {
      createdHome = true;
      await sql`insert into orgs(id,name,kind) values (${home}, 'Directory test', 'home')`;
    }
  });
  afterEach(async () => {
    if (connection) await directory.disconnectDirectory(db, connection, null);
    await sql`delete from identities where email like ${`%@${DOMAIN}`}`;
    ids.length = 0;
  });
  afterAll(async () => {
    await sql`delete from directory_connections where tenant_id=${`tenant-${DOMAIN}`}`;
    if (createdHome) await sql`delete from orgs where id=${home}`;
    await sql.end();
  });

  async function connect(...names: string[]) {
    connection = await directory.connectDirectory(db, { orgId: home, provider: "entra", tenantId: `tenant-${DOMAIN}`, refreshToken: null, actorIdentityId: null });
    return directory.checkDirectory(db, connection, has(...names));
  }

  it("writes nothing until the plan that was seen is the plan applied", async () => {
    const leaver = await person("leaver");
    const first = await connect("ann");
    expect(first).toMatchObject({ applied: false, actions: [{ kind: "suspend", email: `leaver@${DOMAIN}` }] });
    expect(await status(leaver)).toBe("active");

    await directory.addRule(db, { connectionId: connection, groupExternalId: directory.EVERYONE, app: "fennec", role: "member", actorIdentityId: null });
    // The rule made it another plan, and so does somebody joining the directory: neither is applied unseen.
    const second = await directory.applyDirectorySync(db, connection, first.plan!, null, has("ann"));
    const third = await directory.applyDirectorySync(db, connection, second.plan!, null, has("ann", "ben"));
    expect([second.applied, third.applied]).toEqual([false, false]);
    expect(await status(leaver)).toBe("active");
    expect(await here()).toEqual([`leaver@${DOMAIN}`]);

    const applied = await directory.applyDirectorySync(db, connection, third.plan!, null, has("ben", "ann"));
    expect(applied).toMatchObject({ applied: true, error: null });
    expect(await status(leaver)).toBe("suspended");
    expect((await here()).sort()).toEqual([`ann@${DOMAIN}`, `ben@${DOMAIN}`, `leaver@${DOMAIN}`]);
  });

  it("never suspends the last Owner, even from a plan somebody approved", async () => {
    // Every other Owner in this database steps aside for the test.
    const others = await sql`select id from app_grants where app='management' and role='owner' and revoked_at is null`;
    const parked = others.map((row) => row.id as string);
    if (parked.length > 0) await sql`update app_grants set role='viewer' where id in ${sql(parked)}`;
    try {
      const owner = await person("owner");
      await grants.grantApp(db, { identityId: owner, app: "management", role: "owner", actorIdentityId: null });
      const seen = await connect("ann");
      expect(seen.actions).toContainEqual({ kind: "suspend", email: `owner@${DOMAIN}` });
      const applied = await directory.applyDirectorySync(db, connection, seen.plan!, null, has("ann"));
      expect(applied.problems).toContainEqual(expect.objectContaining({ code: "refused", ref: `owner@${DOMAIN}` }));
      expect(await status(owner)).toBe("active");
      expect((await grants.grantsForIdentity(db, owner)).find((grant) => grant.app === "management")?.role).toBe("owner");
    } finally {
      if (parked.length > 0) await sql`update app_grants set role='owner' where id in ${sql(parked)}`;
    }
  });
});
