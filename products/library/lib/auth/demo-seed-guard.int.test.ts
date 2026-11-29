import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomId } from "@codefox/shared/ids/index.ts";
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db, DbOrTx } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { organisations, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";

/**
 * The demo's Library seed (demo/seed/library-demo.ts) renames the organisation and writes the demo's people and pages,
 * so run by hand against a working install it refuses before it writes anything: unless every person in the database
 * is the demo's own (an agent never counts), or it is told --i-know-this-is-not-production, as demo/compose.yml tells
 * it for the demo's own database. The demo's own are example.com addresses only, so DEMO_EMAIL set to a real person's
 * address never makes them the demo's. Imported by its path, so tsc never follows it (its packages resolve inside
 * Library's image, where it is mounted); a tree without demo/ skips this.
 *
 * Who the database holds is the question, and the shared test database holds every other test's people, so this file
 * makes its own database (as first-boot.int.test.ts does), emptied before each test, and drops it at the end. It is the
 * owner's throughout, as the demo's is: CI runs the suite a second time as library_app, which owns nothing and may not
 * create a database, and names the owner in LIBRARY_TEST_OWNER_DATABASE_URL (library-verify.yml, read as
 * lib/db/runtime-role.int.test.ts reads it); else the suite's own URL is the owner.
 */
const SEED = path.join(process.cwd(), "../../demo/seed/library-demo.ts");
type Seed = { refuseUnlessDemo: (db: DbOrTx, own: string[], flagged: boolean) => Promise<void>; NOT_PRODUCTION: string };
const seed = existsSync(SEED) ? ((await import(/* @vite-ignore */ SEED)) as Seed) : null;
const DEMO = ["demo@example.com", "jonah@example.com"];

const name = `library_demo_guard_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
let owner: ReturnType<typeof postgres> | undefined;
let client: ReturnType<typeof postgres> | undefined;
let db: Db;

/** A person with the address given, as the seed's `bootstrapAdmin` or a working install's sign-in makes one. */
async function person(organisationId: string, email: string, role: "admin" | "member" = "member") {
  await db.insert(users).values({ id: newId("usr"), organisationId, kind: "person", email, name: email.split("@")[0]!, role });
}

describe.skipIf(!seed)("the demo's Library seed, run by hand (H17 review)", () => {
  beforeAll(async () => {
    const ownerUrl = assertIntegrationDatabase({ NODE_ENV: process.env.NODE_ENV, TEST_DATABASE_URL: process.env.LIBRARY_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL, CI: process.env.CI });
    owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
    await owner.unsafe(`CREATE DATABASE ${name}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${name}`;
    client = postgres(url.toString(), { max: 2, onnotice: () => {} });
    const dir = path.join(__dirname, "..", "db", "migrations");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await client.unsafe(readFileSync(path.join(dir, file), "utf8"));
    db = drizzle(client, { schema });
  });

  // Migrated by hand, so there is no ledger to keep.
  beforeEach(async () => {
    await truncateAll(client!);
  });

  afterAll(async () => {
    await client?.end();
    await owner?.unsafe(`DROP DATABASE IF EXISTS ${name}`);
    await owner?.end();
  });

  it("refuses a database holding anyone but the demo's own people, naming the flag, and writes nothing", async () => {
    const org = await seedOrg(db);
    await seedPerson(org, { role: "admin" }, db);
    await expect(seed!.refuseUnlessDemo(db, DEMO, false)).rejects.toThrow(/besides the demo's own[\s\S]*--i-know-this-is-not-production/);
    // Importing it ran nothing: the organisation keeps its name.
    expect((await db.select({ name: organisations.name }).from(organisations).where(eq(organisations.id, org.id)))[0]!.name).toBe("Test org");
  });

  it("refuses a solo install whose one person has a real address, even when DEMO_EMAIL names that address", async () => {
    const org = await seedOrg(db);
    await person(org.id, "owner@larkmoor.co.za", "admin");
    // What main() passes when DEMO_EMAIL is set to the install's own person: that address, and the colleague.
    await expect(seed!.refuseUnlessDemo(db, ["Owner@Larkmoor.co.za", "jonah@example.com"], false)).rejects.toThrow(
      /holds 1 person besides the demo's own \(jonah@example\.com; only an example\.com address is the demo's\)/,
    );
    // An address that only ends like the demo's domain is not on it.
    await db.update(users).set({ email: "owner@notexample.com" }).where(eq(users.email, "owner@larkmoor.co.za"));
    await expect(seed!.refuseUnlessDemo(db, ["owner@notexample.com", "jonah@example.com"], false)).rejects.toThrow(/holds 1 person besides the demo's own/);
  });

  it("goes on where every person is the demo's own, whatever their case, and an agent never counts", async () => {
    const org = await seedOrg(db);
    await person(org.id, "demo@example.com", "admin");
    await person(org.id, "jonah@example.com");
    await seedPerson(org, { kind: "agent" }, db);
    await expect(seed!.refuseUnlessDemo(db, DEMO.map((e) => e.toUpperCase()), false)).resolves.toBeUndefined();
  });

  it("goes on whoever the database holds when told it is not production", async () => {
    const org = await seedOrg(db);
    await person(org.id, "owner@larkmoor.co.za", "admin");
    expect(seed!.NOT_PRODUCTION).toBe("i-know-this-is-not-production");
    await expect(seed!.refuseUnlessDemo(db, DEMO, true)).resolves.toBeUndefined();
  });
});
