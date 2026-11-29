import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Bastian: putting a mobile on a contact that a colleague already holds
 * failed as "Tool update_contact failed." (the unique index, scrubbed). The
 * edit is refused in words naming who holds it, and the record is unchanged.
 */
describe("updating a contact onto someone else's email or mobile", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let service: typeof import("@/modules/contacts/service");
  let errors: typeof import("@/mcp/errors");
  const actor = newId("usr");
  const felix = newId("cnt");
  const owen = newId("cnt");
  const digits = String(Date.now()).slice(-7);
  const owenMobile = `+2782${digits}`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    service = await import("@/modules/contacts/service");
    errors = await import("@/mcp/errors");
    await db.insert(schema.users).values({ id: actor, email: `${actor}@test.local`, name: "Identity Editor", role: "admin" });
    await db.insert(schema.contacts).values([
      { id: felix, firstName: "Felix", lastName: "Norland", email: `${felix}@test.local`, normalizedEmail: `${felix}@test.local`, preferredLanguage: "en", source: "manual" },
      { id: owen, firstName: "Owen", lastName: "Tremaine", email: `${owen}@test.local`, normalizedEmail: `${owen}@test.local`, phone: owenMobile, normalizedPhone: owenMobile, preferredLanguage: "en", source: "manual" },
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("refuses a mobile someone else holds, naming them, and changes nothing", async () => {
    const err = await db
      .transaction((tx) => service.updateContact(tx, felix, { phone: owenMobile }, actor))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(service.ContactError);
    expect((err as Error).message).toContain("Owen Tremaine");
    expect((err as Error).message).toContain(owen);
    // MCP passes it through instead of "Tool update_contact failed."
    expect(errors.publicErrorText("update_contact", err, { allowDuplicate: false })).toContain("Owen Tremaine");
    const [row] = await db.select().from(schema.contacts).where(eq(schema.contacts.id, felix));
    expect(row?.normalizedPhone).toBeNull();
  });

  it("refuses an email someone else holds", async () => {
    const err = await db
      .transaction((tx) => service.updateContact(tx, felix, { email: `${owen}@test.local` }, actor))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(service.ContactError);
    expect((err as Error).message).toContain("email of Owen Tremaine");
  });

  it("still saves a number nobody holds, and re-saving one's own", async () => {
    const free = `+2783${digits}`;
    await db.transaction((tx) => service.updateContact(tx, felix, { phone: free }, actor));
    await db.transaction((tx) => service.updateContact(tx, felix, { phone: free }, actor));
    const [row] = await db.select().from(schema.contacts).where(eq(schema.contacts.id, felix));
    expect(row?.normalizedPhone).toBe(free);
  });
});
