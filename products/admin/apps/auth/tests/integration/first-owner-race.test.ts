import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * On a console with no Owner, home-domain staff who sign in at the same moment must not all become Owners.
 * The "is there an Owner" check and the grant are one step under the management lock.
 *
 * Needs a disposable database with no existing owners and migrations applied (see signin-sso.test.ts).
 */
describe("first sign-ins on an empty console", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let signInWithSso: typeof import("@/modules/signin/service").signInWithSso;
  let home: string;
  let createdHome = false;
  const ids: string[] = [];
  const domain = `home-${randomBytes(3).toString("hex")}.test`;
  let savedDomain: string | null = null;

  const activeOwners = () => sql`select i.id from identities i join app_grants g on g.identity_id=i.id
    where g.app='management' and g.role='owner' and g.revoked_at is null and i.status='active' and i.kind='person'`;

  async function staff(n: number) {
    const id = newId("idn");
    ids.push(id);
    const email = `staff${n}-${randomBytes(2).toString("hex")}@${domain}`;
    const subject = `sub-${id}`;
    await sql`insert into identities (id,email,org_id) values (${id}, ${email}, ${home})`;
    await sql`insert into sso_links (id,identity_id,provider,subject) values (${newId("sso")}, ${id}, 'google', ${subject})`;
    return { id, email, subject };
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    ({ signInWithSso } = await import("@/modules/signin/service"));
    expect(await activeOwners(), "Use a disposable test database with no existing owners").toHaveLength(0);
    const [org] = await sql`select id, domain from orgs where kind='home'`;
    home = org?.id ?? newId("org");
    if (org) {
      savedDomain = org.domain;
      await sql`update orgs set domain=${domain} where id=${home}`;
    } else {
      createdHome = true;
      await sql`insert into orgs(id,name,kind,domain) values (${home}, 'First owner race test', 'home', ${domain})`;
    }
  });

  afterAll(async () => {
    for (const id of ids.splice(0)) {
      await sql`delete from app_grants where identity_id=${id}`;
      await sql`delete from identities where id=${id}`;
    }
    if (createdHome) await sql`delete from orgs where id=${home}`;
    else await sql`update orgs set domain=${savedDomain} where id=${home}`;
    await sql.end();
  });

  it("makes exactly one of several simultaneous home-domain sign-ins the Owner", async () => {
    const people = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => staff(n)));

    const results = await Promise.all(
      people.map((p) =>
        signInWithSso(db, { provider: "google", subject: p.subject, email: p.email, name: "Staff", picture: null }),
      ),
    );

    expect(await activeOwners()).toHaveLength(1);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toHaveLength(people.length - 1);
  });
});
