import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Editing an organization onto a domain another one already holds.
 *
 * `createOrg` always turned the `orgs.domain` unique into a sentence; `updateOrg`
 * did not, so the same mistake made in the settings form reached the error page
 * as a raw Postgres constraint — and with scripts off (ADMIN-9) a bare 500. It
 * is now the same `OrgRefused` the create form shows, which `run()` in
 * `actions.ts` returns as the form's error text.
 *
 * Requires migrations already applied to TEST_DATABASE_URL. A refused update
 * writes no audit row (its transaction rolls back), so cleanup is the two orgs;
 * the few updates that go through leave their audit rows, which name no row
 * that outlives the run.
 */
describe("updateOrg onto a taken domain", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let updateOrg: typeof import("@/modules/orgs/service").updateOrg;

  const first = newId("org");
  const second = newId("org");
  // Org ids carry underscores, which no email domain may: the domains are spelled with hyphens.
  const domainOf = (id: string) => `${id.replace(/_/g, "-")}.test.local`;
  const takenDomain = domainOf(first);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    ({ updateOrg } = await import("@/modules/orgs/service"));

    await db.insert(schema.orgs).values([
      { id: first, name: "First", domain: takenDomain },
      { id: second, name: "Second", domain: domainOf(second) },
    ]);
  });

  afterAll(async () => {
    for (const id of [first, second]) {
      await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
    }
    await sql.end();
  });

  it("is refused with the create form's sentence, and changes nothing", async () => {
    await expect(
      updateOrg(db, second, { name: "Renamed", domain: takenDomain, actorIdentityId: null }),
    ).rejects.toMatchObject({
      name: "OrgRefused",
      code: "duplicate_domain",
      message: "an organization already exists with that domain.",
    });

    const [row] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, second));
    expect(row?.name).toBe("Second");
    expect(row?.domain).toBe(domainOf(second));
  });

  it("refuses a domain that is not one, or is a personal-mail provider, and changes nothing (FL-10)", async () => {
    for (const domain of ["not a domain", "localhost", "acme", "-acme.com", "gmail.com", "owner@acme.com.au extra"]) {
      await expect(
        updateOrg(db, second, { name: "Renamed", domain, actorIdentityId: null }),
      ).rejects.toMatchObject({ name: "OrgRefused", code: "invalid_domain" });
    }
    const [row] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, second));
    expect(row?.name).toBe("Second");
    expect(row?.domain).toBe(domainOf(second));
  });

  it("normalizes what a person pastes: an address's @ part or a URL is kept as the domain", async () => {
    const fresh = `${second.replace(/_/g, "-")}-new.example`;
    await updateOrg(db, second, { domain: `https://${fresh.toUpperCase()}/about`, actorIdentityId: null });
    const [row] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, second));
    expect(row?.domain).toBe(fresh);
  });

  it("does not judge a stored domain sent back unchanged, so a rename still saves", async () => {
    await db.update(schema.orgs).set({ domain: "gmail.com" }).where(eq(schema.orgs.id, second));
    await updateOrg(db, second, { name: "Renamed", domain: "gmail.com", actorIdentityId: null });
    const [row] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, second));
    expect(row?.name).toBe("Renamed");
  });

  // "Let anyone on this domain join", for a domain where anybody can get an address (F24).
  it("attack: joining by domain cannot be turned on for a public mail domain, by either field", async () => {
    // The tests above leave `second` on gmail.com; start from its own domain with joining off.
    await db.update(schema.orgs).set({ domain: domainOf(second), autoProvision: false }).where(eq(schema.orgs.id, second));

    // Typing one in is refused outright (FL-10), joining on or off, and nothing is stored.
    await expect(
      updateOrg(db, second, { domain: "gmail.com", autoProvision: true, actorIdentityId: null }),
    ).rejects.toMatchObject({ name: "OrgRefused", code: "invalid_domain" });

    // On for the company's own domain is fine; moving that organization to a public mail domain is then refused.
    await updateOrg(db, second, { autoProvision: true, actorIdentityId: null });
    await expect(updateOrg(db, second, { domain: "outlook.com", actorIdentityId: null })).rejects.toMatchObject({ code: "invalid_domain" });

    const [row] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, second));
    expect(row).toMatchObject({ domain: domainOf(second), autoProvision: true });

    // A public mail domain an earlier release stored, with joining off, stays an ordinary domain mapping; turning
    // joining on for it is refused.
    await db.update(schema.orgs).set({ domain: "trashmail.com", autoProvision: false }).where(eq(schema.orgs.id, second));
    await expect(updateOrg(db, second, { autoProvision: true, actorIdentityId: null })).rejects.toMatchObject({
      name: "OrgRefused",
      code: "public_mail_domain",
      message: expect.stringContaining("trashmail.com is a public mail domain"),
    });
  });

  it("leaves an organization that already holds that pair as it is, and does not refuse its other edits", async () => {
    await db.update(schema.orgs).set({ domain: "trashmail.com", autoProvision: true }).where(eq(schema.orgs.id, second));
    const renamed = await updateOrg(db, second, { name: "Second, renamed", domain: "trashmail.com", autoProvision: true, actorIdentityId: null });
    expect(renamed).toMatchObject({ name: "Second, renamed", domain: "trashmail.com", autoProvision: true });
  });
});
