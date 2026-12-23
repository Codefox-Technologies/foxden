import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { provisionUser, syncStaffRolesFromAdmin } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * A person Admin suspended is switched off here by the fold, under the rules the People page keeps: the last person
 * who can manage Culpeo stays on, and somebody Admin did not name is not touched.
 */
let db: Database;
let close: () => Promise<void>;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = "https://support.example.test";
  process.env.ORG_NAME = "Test team";
  process.env.CODEFOX_AUTH_ISSUER = "https://admin.example.test";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.test";
  process.env.CODEFOX_AUTH_FEED_SECRET = "s".repeat(32);
  process.env.ACCESS_ENFORCEMENT = "enforce";
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
beforeEach(async () => {
  delete process.env.STAFF_MANAGED_BY;
  await resetTestDatabase();
});
afterAll(() => close());

const person = (name: string, role: "admin" | "member") => provisionUser(db, { email: `${name}@example.test`, name, password: "a-fixture-password", role });
const statuses = async () => Object.fromEntries(((await db.execute(sql`select name, status from users`)) as unknown as { name: string; status: string }[]).map((u) => [u.name, u.status]));

it("switches off who Admin removed, keeps the last manager, and touches nobody else", async () => {
  const [ann, bob, cy] = [await person("ann", "admin"), await person("bob", "member"), await person("cy", "member")];
  // People are made before Admin takes them over: under it, the product's own People door is shut.
  process.env.STAFF_MANAGED_BY = "admin";
  const grants = async () => new Map([[cy.id, { role: "member", grantedAt: "2026-12-01T09:00:00.000Z" }]]);
  const removed = async () => new Map([[ann.id, {}], [bob.id, {}]]);

  expect(await syncStaffRolesFromAdmin(db, grants, removed)).toMatchObject({ deactivated: 1, kept: [ann.id] });
  expect(await statuses()).toEqual({ ann: "active", bob: "deactivated", cy: "active" });
  const audit = (await db.execute(sql`select action, actor_user_id, details->>'source' as source from audit_events where action = 'staff_disabled'`)) as unknown as Record<string, unknown>[];
  expect(audit).toEqual([{ action: "staff_disabled", actor_user_id: null, source: "codefox-admin" }]);

  // A read that could not be trusted (null) changes nobody, and a grant given back switches Bob on again.
  expect(await syncStaffRolesFromAdmin(db, grants, async () => null)).toMatchObject({ deactivated: 0 });
  const later = new Date(Date.now() + 60_000).toISOString();
  expect(await syncStaffRolesFromAdmin(db, async () => new Map([[bob.id, { role: "member", grantedAt: later }]]), async () => new Map())).toMatchObject({ reactivated: 1 });
  expect((await statuses()).bob).toBe("active");
});
