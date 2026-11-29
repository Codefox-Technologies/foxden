import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * A rename has to move `normalized_name` with it.
 *
 * Renaming shipped in #411 and nothing ever rewrote that column — it is
 * otherwise only written on insert, by `findOrCreateCompany`. So a renamed
 * company kept the normalized form of its OLD name and every dedup path that
 * reads the column stopped finding it. The symptom is the opposite of what a
 * rename is for: correct a bad name, then import a list containing the good
 * one, and you get a second company instead of a match.
 */
describe("company rename keeps dedup working", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let updateCompany: typeof import("@/modules/companies/service").updateCompany;
  let findOrCreateCompany: typeof import("@/modules/contacts/service").findOrCreateCompany;

  let userId: string;
  let companyId: string;
  const goodName = `Acme Widgets ${Date.now()}`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ updateCompany } = await import("@/modules/companies/service"));
    ({ findOrCreateCompany } = await import("@/modules/contacts/service"));

    userId = newId("usr");
    await db.insert(schema.users).values({
      id: userId,
      email: `rep-${userId}@codefox.ai`,
      name: "Rep",
      role: "member",
    });
    // The shape the LinkedIn extension actually produced: a date range captured
    // as a company name.
    companyId = await db.transaction((tx) => findOrCreateCompany(tx, "Feb 2023 - Present"));
  });

  afterAll(async () => {
    await db.delete(schema.companies).where(eq(schema.companies.id, companyId));
    await db.delete(schema.users).where(eq(schema.users.id, userId));
    await sql.end({ timeout: 5 });
  });

  it("rewrites normalized_name so the corrected name dedups to the same row", async () => {
    await db.transaction((tx) => updateCompany(tx, companyId, { name: goodName }, userId));

    const [row] = await db
      .select()
      .from(schema.companies)
      .where(eq(schema.companies.id, companyId));
    expect(row!.name).toBe(goodName);
    // The whole point: the column tracks the new name, not the old one.
    expect(row!.normalizedName).not.toBe("feb 2023 present");
    expect(row!.normalizedName).toBe(goodName.toLowerCase());

    // And the dedup path agrees — typing the corrected name finds THIS row
    // rather than minting a second company.
    const again = await db.transaction((tx) => findOrCreateCompany(tx, goodName));
    expect(again).toBe(companyId);
  });
});
