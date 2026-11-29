import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { organisations } from "@/lib/db/schema";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { hybridOn, setHybridOn } from "./hybrid-settings";

/**
 * Rule 3 of the build phase for hybrid search (0052): a fresh install has it on, and an upgrade never switches it on.
 * 0052 writes no row (lib/rooms/migration-0044.int.test.ts holds every later migration to that), so the default is
 * read: an organisation made after 0052 ran is on, and one that existed when it ran, which is what an upgrade finds,
 * is off until an admin switches it on. Needs no pgvector: the switch is in 0052's part that runs everywhere.
 */
describe("hybrid search's default, on an upgrade and on a fresh install", () => {
  it("is on for an organisation made after 0052 ran, and off for one that existed when it ran", async () => {
    const fresh = await seedOrg();
    expect(await hybridOn(getDb(), fresh.id)).toBe(true);

    const upgraded = await seedOrg();
    await getDb().execute(sql`
      UPDATE organisations SET created_at = (SELECT applied_at FROM schema_migrations WHERE name = '0052_hybrid_search.sql') - interval '1 day'
       WHERE id = ${upgraded.id}`);
    expect(await hybridOn(getDb(), upgraded.id)).toBe(false);

    // An admin's choice wins either way.
    const admin = await seedPerson(upgraded, { role: "admin" });
    expect(await setHybridOn(getDb(), admin, true)).toBe(true);
    expect(await hybridOn(getDb(), upgraded.id)).toBe(true);
    const [row] = await getDb().select({ at: organisations.createdAt }).from(organisations).where(eq(organisations.id, upgraded.id));
    expect(row!.at.getTime()).toBeLessThan(Date.now() - 86_000_000);
  });
});
