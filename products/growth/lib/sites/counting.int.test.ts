import { afterAll, beforeEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/lib/db/client";
import { trackedSites, users } from "@/lib/db/schema";
import { addTrackedSite } from "@/lib/revenue/sites";
import { closeOwner, resetDb } from "@/lib/test/db";
import { countSiteVisits, siteCounting } from "./counting";
import { createSite, type SiteRow } from "./sites";

/** A website is added once: its visits are counted from its own page, on a real database. */
const db = getDb();
const person = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
const site = async (origins: string[]) => (await createSite(db, await person("usr_ada"), { name: "Our website", origins }, { via: "screen" })) as SiteRow;

beforeEach(async () => {
  await resetDb();
  await db.insert(users).values([{ id: "usr_ada", email: "ada@larkmoor.test", name: "Ada", role: "admin" }, { id: "usr_sam", email: "sam@larkmoor.test", name: "Sam", role: "member" }]);
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

it("counts a site's visits on every address it has, once however often it is pressed", async () => {
  const s = await site(["https://larkmoor-supply.com", "https://www.larkmoor-supply.com"]);
  expect(await siteCounting(db, s)).toEqual({ tracked: [], uncounted: ["larkmoor-supply.com", "www.larkmoor-supply.com"] });
  expect(await countSiteVisits(db, await person("usr_ada"), s.id)).toMatchObject({ name: "Our website", mode: "count", hosts: ["larkmoor-supply.com", "www.larkmoor-supply.com"] });
  await countSiteVisits(db, await person("usr_ada"), s.id);
  expect(await db.select().from(trackedSites)).toHaveLength(1);
  expect((await siteCounting(db, s)).uncounted).toEqual([]);
});

it("gives an address the site gained to the tracked site it has, and leaves its mode as it was", async () => {
  await addTrackedSite(db, await person("usr_ada"), { name: "Website", hosts: ["larkmoor-supply.com"], mode: "off" }, "screen");
  const s = await site(["https://larkmoor-supply.com", "https://shop.larkmoor-supply.com"]);
  expect((await siteCounting(db, s)).uncounted).toEqual(["shop.larkmoor-supply.com"]);
  expect(await countSiteVisits(db, await person("usr_ada"), s.id)).toMatchObject({ name: "Website", mode: "off", hosts: ["larkmoor-supply.com", "shop.larkmoor-supply.com"] });
});

it("is a manager's", async () => {
  const s = await site(["https://larkmoor-supply.com"]);
  expect(await countSiteVisits(db, await person("usr_sam"), s.id)).toHaveProperty("error");
  expect(await db.select().from(trackedSites)).toEqual([]);
});
