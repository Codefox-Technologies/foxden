import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { newId } from "@/common/ids";

// Before anything reads env(): this instance names no sign-in domain. Until
// FNC-95 that meant codefox.ai, so on a client's box every @codefox.ai address
// below counted as one of theirs.
delete process.env.ALLOWED_EMAIL_DOMAINS;

/**
 * With no sign-in domain named, nothing is ours by its domain alone. A
 * colleague is still a Fennec user or a brand's signatory — `isColleague` keeps
 * those — and the Gmail sync treats no contact's mail as internal.
 */
describe("an instance that names no sign-in domain", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let isColleague: typeof import("@/modules/capture/colleague").isColleague;
  let syncableContacts: typeof import("@/modules/integrations/google/auto-sync").syncableContacts;

  const userId = newId("usr");
  const contactId = newId("cnt");
  const userEmail = `rep-${userId}@codefox.ai`;
  const vendorEmail = `vendor-${contactId}@codefox.ai`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ isColleague } = await import("@/modules/capture/colleague"));
    ({ syncableContacts } = await import("@/modules/integrations/google/auto-sync"));
    await db.insert(schema.users).values({ id: userId, email: userEmail, name: "Rep", role: "member" });
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Vendor",
      email: vendorEmail,
      normalizedEmail: vendorEmail,
      source: "outbound",
    });
  });

  afterAll(async () => {
    await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    await db.delete(schema.users).where(eq(schema.users.id, userId));
    await sql.end({ timeout: 5 });
  });

  it("counts nobody a colleague for their domain", async () => {
    expect(await isColleague(db, vendorEmail)).toBe(false);
  });

  it("still counts a Fennec user as one", async () => {
    expect(await isColleague(db, userEmail)).toBe(true);
  });

  it("treats no contact's mail as internal", async () => {
    expect((await syncableContacts()).get(vendorEmail)).toBe(contactId);
  });
});
