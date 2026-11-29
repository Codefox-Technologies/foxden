import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

/**
 * A NEW install files the signed documents that belong to a room or a deal in Vulpes Library, and an
 * install that exists keeps exactly what it has (`./new-install.ts`, migration 0043).
 *
 * Both halves are here. The new install's choice is its own settings row, written with its first person through
 * either first boot. An install from before is read three ways (a row that files nothing, a row that files signed
 * documents, and no row at all), each through migration 0043 itself and then through somebody else signing in, and
 * each must read as it did.
 *
 * First boot needs an empty `users` table, so this file migrates a database of its own, as
 * `lib/auth/first-owner.int.test.ts` does.
 */
vi.hoisted(() => {
  process.env.SEED_OWNER_EMAIL = "owner@corsac.test";
});

const { db: suiteDb } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { adminEvents, instanceSettings, userInvites, users } = schema;
const { bootstrapAdmin } = await import("@/lib/auth/bootstrap");
const { findOrCreateSsoUser } = await import("@/lib/auth/sso");
const { getInstanceSettings } = await import("@/lib/settings");
const { libraryFilingChoice } = await import("./filing-from");

const CORSAC = fileURLToPath(new URL("../..", import.meta.url));
const suiteUrl = process.env.CORSAC_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!;
const freshName = `${new URL(suiteUrl).pathname.slice(1)}_new_install`;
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

beforeEach(async () => {
  await db.delete(adminEvents);
  await db.delete(instanceSettings);
  await db.delete(userInvites);
  await db.delete(users);
});

const filing = async () => {
  const s = await getInstanceSettings(db);
  return { kinds: s.libraryFiling, from: s.libraryFilingFrom, choice: libraryFilingChoice(s.libraryFiling, s.libraryFilingFrom) };
};
const firstSetupEvents = async () =>
  (await db.select().from(adminEvents)).filter((e) => e.action === "library_filing.set").map((e) => [e.actorUserId, e.detail]);

describe("a new install", () => {
  it("made through a sign-in door starts filing the documents made for a room or a deal", async () => {
    await findOrCreateSsoUser(db, { email: "owner@corsac.test", name: "The Owner" });
    expect(await filing()).toEqual({ kinds: ["signed"], from: "products", choice: "products" });
    expect(await firstSetupEvents()).toEqual([[null, { from: [], to: ["signed"], documentsTo: "products", firstSetup: true }]]);
  });

  it("made through the password first boot starts the same", async () => {
    await bootstrapAdmin(db, { email: "founder@corsac.test", name: "Founder", password: "correct-horse-battery" });
    expect(await filing()).toEqual({ kinds: ["signed"], from: "products", choice: "products" });
    expect(await firstSetupEvents()).toHaveLength(1);
  });

  it("is given the choice once: the people who join after change nothing, and a manager's own choice stands", async () => {
    await findOrCreateSsoUser(db, { email: "owner@corsac.test", name: null });
    await db.update(instanceSettings).set({ libraryFiling: [] });
    await findOrCreateSsoUser(db, { email: "second@corsac.test", name: null });
    expect(await filing()).toEqual({ kinds: [], from: "products", choice: "none" });
    expect(await firstSetupEvents()).toHaveLength(1);
  });

  it("keeps a settings row that was there before its first person", async () => {
    await getInstanceSettings(db);
    await findOrCreateSsoUser(db, { email: "owner@corsac.test", name: null });
    expect(await filing()).toEqual({ kinds: [], from: "all", choice: "none" });
    expect(await firstSetupEvents()).toEqual([]);
  });
});

describe("an install from before", () => {
  /** The table as it was before 0043, holding what that install held, then the migration itself. */
  async function upgraded(held: "{}" | "{signed}" | null): Promise<void> {
    await freshSql.unsafe(`INSERT INTO users (id, email, name, role) VALUES ('usr_before', 'before@corsac.test', 'Before', 'admin')`);
    await freshSql.unsafe(`ALTER TABLE instance_settings DROP COLUMN library_filing_from`);
    if (held) await freshSql.unsafe(`INSERT INTO instance_settings (id, library_filing) VALUES ('default', '${held}')`);
    await freshSql.unsafe(await readFile(new URL("../db/migrations/0043_library_filing_from.sql", import.meta.url), "utf8"));
  }

  it("that filed nothing still files nothing", async () => {
    await upgraded("{}");
    expect(await filing()).toEqual({ kinds: [], from: "all", choice: "none" });
  });

  it("that filed its signed documents still files every one of them", async () => {
    await upgraded("{signed}");
    expect(await filing()).toEqual({ kinds: ["signed"], from: "all", choice: "all" });
  });

  it("that never opened its settings still files nothing when it first does", async () => {
    await upgraded(null);
    expect(await filing()).toEqual({ kinds: [], from: "all", choice: "none" });
  });

  it("reads the same after people sign in and join: nothing is seeded for it, and nothing is recorded", async () => {
    for (const held of ["{}", "{signed}", null] as const) {
      await db.delete(instanceSettings);
      await db.delete(users);
      await upgraded(held);
      const before = held ? await db.select().from(instanceSettings) : [];
      // The owner's address is an ordinary one on an install that has its manager, and so is anybody else's.
      await findOrCreateSsoUser(db, { email: "owner@corsac.test", name: null });
      await findOrCreateSsoUser(db, { email: "joiner@corsac.test", name: null });
      await expect(bootstrapAdmin(db, { email: "late@corsac.test", name: "Late", password: "correct-horse-battery" })).rejects.toThrow();
      expect(await db.select().from(instanceSettings)).toEqual(before);
      expect(await filing()).toEqual(
        held === "{signed}" ? { kinds: ["signed"], from: "all", choice: "all" } : { kinds: [], from: "all", choice: "none" },
      );
      expect(await firstSetupEvents()).toEqual([]);
    }
  });
});
