import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { randomId } from "@codefox/shared/ids/index.ts";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import { getDb, type Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { organisations, spaceMembers, spaces, users } from "@/lib/db/schema";
import { bootstrapAdmin, ensurePersonalSpace, findOrCreateSsoUser, needsSetup } from "./provision";

/**
 * First boot needs an install with nobody in it, which the shared test database never is again after
 * its first test. So this file makes its own database, migrates it, and drops it at the end.
 */

const name = `library_first_boot_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
let client: ReturnType<typeof postgres>;
let fresh: Db;

beforeAll(async () => {
  process.env.SEED_OWNER_EMAIL = "Owner@Acme.Test";
  await getDb().execute(`CREATE DATABASE ${name}`);
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${name}`;
  client = postgres(url.toString(), { max: 4, onnotice: () => {} });
  const dir = path.join(__dirname, "..", "db", "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await client.unsafe(readFileSync(path.join(dir, file), "utf8"));
  fresh = drizzle(client, { schema });
});

afterAll(async () => {
  await client?.end();
  await getDb().execute(`DROP DATABASE IF EXISTS ${name}`);
});

describe("first boot", () => {
  it("admits nobody but the named owner before it, and makes nobody", async () => {
    expect(await needsSetup(fresh)).toBe(true);
    expect(await findOrCreateSsoUser(fresh, { email: "someone@acme.test", name: "Someone" })).toEqual({ refuse: "setup_required" });
    expect(await needsSetup(fresh)).toBe(true);
  });

  it("makes exactly one first manager when two password first boots race, in the organisation of their domain", async () => {
    const tries = await Promise.all([
      bootstrapAdmin(fresh, { email: "Ada@Acme.Test", name: "Ada", password: "correct horse battery" }),
      bootstrapAdmin(fresh, { email: "bob@acme.test", name: "Bob", password: "correct horse battery" }),
    ]);
    const made = tries.filter((u) => u !== null);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ role: "admin", organisationId: "org_acme_test", kind: "person" });
    expect(made[0]!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await fresh.select().from(organisations)).toMatchObject([{ id: "org_acme_test", domain: "acme.test", name: "Acme" }]);
    expect(await fresh.select().from(users)).toHaveLength(1);
    // The owner's door is closed now too: past first boot their sign-in is ordinary.
    expect(await bootstrapAdmin(fresh, { email: "late@acme.test", name: "Late", password: "correct horse battery" })).toBeNull();
  });

  it("then admits a new address only into the organisation that holds its domain, or the one Admin names", async () => {
    const colleague = await findOrCreateSsoUser(fresh, { email: "Carol@acme.test", name: "Carol" });
    expect(colleague).toMatchObject({ email: "carol@acme.test", organisationId: "org_acme_test", role: "member" });
    expect(await findOrCreateSsoUser(fresh, { email: "carol@acme.test", name: "Changed" })).toMatchObject({ id: (colleague as { id: string }).id, name: "Carol" });
    expect(await findOrCreateSsoUser(fresh, { email: "dan@elsewhere.test", name: "Dan" })).toEqual({ refuse: "refused" });

    const viaAdmin = await findOrCreateSsoUser(fresh, { email: "erin@beta.test", name: "Erin", orgId: "org_beta" });
    expect(viaAdmin).toMatchObject({ organisationId: "org_beta", role: "member" });
    expect(await findOrCreateSsoUser(fresh, { email: "x@y.test", name: null, appUserId: (viaAdmin as { id: string }).id })).toMatchObject({ email: "erin@beta.test" });

    await fresh.insert(users).values({ id: "usr_agent0000000001", organisationId: "org_acme_test", kind: "agent", email: "bot@acme.test", name: "Bot" });
    expect(await findOrCreateSsoUser(fresh, { email: "bot@acme.test", name: "Bot" })).toEqual({ refuse: "refused" });
  });

  it("gives each person one personal space, theirs alone, made by the system", async () => {
    const [ada] = await fresh.select().from(users).where(eq(users.role, "admin"));
    const ids = await Promise.all([ensurePersonalSpace(fresh, ada!), ensurePersonalSpace(fresh, ada!)]);
    expect(new Set(ids).size).toBe(1);
    const mine = await fresh.select().from(spaces).where(eq(spaces.ownerId, ada!.id));
    expect(mine).toMatchObject([{ kind: "personal", visibility: "private", createdBy: null, createdChannel: "editor", name: "Personal" }]);
    expect(await fresh.select().from(spaceMembers).where(eq(spaceMembers.spaceId, ids[0]!))).toMatchObject([{ userId: ada!.id, spaceRight: "manage" }]);
  });
});

describe("first boot through a door, for the named owner", () => {
  it("makes them the manager of the organisation Admin names", async () => {
    // A second empty install, for the door path: every table, since this database was migrated by hand and keeps no ledger.
    await truncateAll(client);
    const owner = await findOrCreateSsoUser(fresh, { email: "owner@acme.test", name: "Owner", orgId: "org_acme" });
    expect(owner).toMatchObject({ role: "admin", organisationId: "org_acme", email: "owner@acme.test" });
  });
});
