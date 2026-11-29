import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

/**
 * Corsac's first time, like Fennec's. Before, the first "Continue with Codefox" (or Google) on an empty
 * install made that person a `member` — which closed `/setup` (`needsSetup` is "no users") and could leave the install
 * with no admin at all. Now whoever signs in as `SEED_OWNER_EMAIL` while Corsac has no user becomes the admin, and
 * anybody else is refused until they have (`@codefox/shared/auth/first-owner`).
 *
 * First boot needs an empty `users` table, and this suite shares one scratch database whose other files leave
 * documents behind (an owner cannot be deleted under them). So this file migrates a database of its own, named after
 * the suite's, and drops it after — Fennec's `first-install.test.ts` does the same.
 */
vi.hoisted(() => {
  process.env.SEED_OWNER_EMAIL = "Owner@Corsac.test";
});

const { db: suiteDb } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { userInvites, users } = schema;
const { bootstrapAdmin, needsSetup } = await import("./bootstrap");
const { createInvite } = await import("./invite");
const { findOrCreateSsoUser } = await import("./sso");

const CORSAC = fileURLToPath(new URL("../..", import.meta.url));
// The owner's URL in the `corsac_app` run (CORSAC_TEST_OWNER_DATABASE_URL): making a database, and migrating it, is
// exactly what the runtime login may not do. Unset, the suite's own URL, as before.
const suiteUrl = process.env.CORSAC_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!;
const freshName = `${new URL(suiteUrl).pathname.slice(1)}_first_owner`;
const freshUrl = Object.assign(new URL(suiteUrl), { pathname: `/${freshName}` }).toString();
let freshSql: postgres.Sql;
let db: typeof suiteDb;

async function onSuiteServer(...statements: string[]): Promise<void> {
  const admin = postgres(suiteUrl, { max: 1, onnotice: () => {} });
  try {
    for (const statement of statements) await admin.unsafe(statement);
  } finally {
    await admin.end({ timeout: 5 });
  }
}

beforeAll(async () => {
  await onSuiteServer(`DROP DATABASE IF EXISTS "${freshName}" WITH (FORCE)`, `CREATE DATABASE "${freshName}"`);
  await promisify(execFile)("node", ["scripts/db-migrate.mjs"], {
    cwd: CORSAC,
    env: { PATH: process.env.PATH, NODE_ENV: "test", DATABASE_URL: freshUrl },
  });
  freshSql = postgres(freshUrl, { max: 5, onnotice: () => {} });
  db = drizzle(freshSql, { schema }) as unknown as typeof suiteDb;
}, 120_000);

afterAll(async () => {
  delete process.env.SEED_OWNER_EMAIL;
  await freshSql?.end({ timeout: 5 });
  await onSuiteServer(`DROP DATABASE IF EXISTS "${freshName}" WITH (FORCE)`);
}, 60_000);

const signIn = (email: string, name: string | null = null) => findOrCreateSsoUser(db, { email, name });
const people = async () =>
  (await db.select({ email: users.email, role: users.role }).from(users)).map((u) => `${u.email}:${u.role}`).sort();

beforeEach(async () => {
  await db.delete(userInvites); // invited_by has no ON DELETE cascade
  await db.delete(users);
});

describe("first boot through a sign-in door", () => {
  it("makes the owner the manager, with no password", async () => {
    const owner = await signIn(" OWNER@corsac.test", "The Owner");
    expect(owner).toMatchObject({ email: "owner@corsac.test", name: "The Owner", role: "admin", passwordHash: null });
    expect(await needsSetup(db)).toBe(false);
    // The same admin next time, not a second account.
    expect(await signIn("owner@corsac.test")).toMatchObject({ id: "id" in owner ? owner.id : "", role: "admin" });
    expect(await people()).toEqual(["owner@corsac.test:admin"]);
  });

  it("refuses anybody else — even one Codefox Admin invited as a manager — and leaves first boot open", async () => {
    await createInvite(db, null, "invited@corsac.test", "admin");
    expect(await signIn("someone@corsac.test")).toEqual({ refuse: "setup_required" });
    expect(await signIn("invited@corsac.test")).toEqual({ refuse: "setup_required" });
    expect(await people()).toEqual([]);
    expect(await needsSetup(db)).toBe(true);
    // The owner can still take it; after that the invitation is honoured as before.
    await signIn("owner@corsac.test");
    expect(await signIn("invited@corsac.test")).toMatchObject({ role: "admin" });
    expect(await signIn("someone@corsac.test")).toMatchObject({ role: "member" });
    expect(await people()).toEqual(["invited@corsac.test:admin", "owner@corsac.test:admin", "someone@corsac.test:member"]);
  });

  it("two first sign-ins at once make one manager", async () => {
    const results = await Promise.all([signIn("owner@corsac.test"), signIn("Owner@Corsac.test"), signIn("owner@corsac.test ")]);
    expect(new Set(results.map((r) => ("id" in r ? r.id : null))).size).toBe(1);
    expect(await people()).toEqual(["owner@corsac.test:admin"]);
  });

  it("racing a password first boot, exactly one of them makes the manager", async () => {
    await Promise.allSettled([
      signIn("owner@corsac.test"),
      bootstrapAdmin(db, { email: "founder@corsac.test", name: "Founder", password: "correct-horse-battery" }),
    ]);
    expect((await people()).filter((p) => p.endsWith(":admin"))).toHaveLength(1);
  });

  it("leaves an install that already has a manager exactly as it was", async () => {
    const founder = await bootstrapAdmin(db, { email: "founder@corsac.test", name: "Founder", password: "correct-horse-battery" });
    // The owner's address is an ordinary one now: a member, never a second admin.
    expect(await signIn("owner@corsac.test")).toMatchObject({ role: "member" });
    expect(await signIn("founder@corsac.test")).toMatchObject({ id: founder.id, role: "admin" });
    expect(await people()).toEqual(["founder@corsac.test:admin", "owner@corsac.test:member"]);
  });
});
