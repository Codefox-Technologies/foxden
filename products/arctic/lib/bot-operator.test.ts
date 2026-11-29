import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The notetaker's sessions are shared by every org on a box, so on a box
 * several orgs share only the deployment's operators may drive them.
 */
const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const savedAdmins = process.env.ADMIN_EMAILS;
const { applySchema, getDb } = await import("./db");
await applySchema();
const { botOperatorRefusal, BOT_OPERATOR_ONLY } = await import("./bot-operator");

const admin = (email: string, orgId = "org_a_test") => ({ userId: "u", orgId, role: "admin" as const, email });

beforeEach(async () => {
  const db = getDb()!;
  await db`delete from users`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values ('org_a_test', 'a.test', 'A')`;
  process.env.ADMIN_EMAILS = "ops@a.test";
});

afterAll(async () => {
  if (savedAdmins === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = savedAdmins;
  await testDb.drop();
});

describe("botOperatorRefusal", () => {
  it("lets any manager of a single-organization box connect, as before", async () => {
    expect(await botOperatorRefusal(admin("boss@a.test"))).toBeNull();
  });

  it("refuses a manager on a box several organizations share", async () => {
    await getDb()!`insert into organizations (id, domain, name) values ('org_b_test', 'b.test', 'B')`;
    expect(await botOperatorRefusal(admin("boss@b.test", "org_b_test"))).toBe(BOT_OPERATOR_ONLY);
  });

  it("lets the deployment's operators connect on a shared box", async () => {
    await getDb()!`insert into organizations (id, domain, name) values ('org_b_test', 'b.test', 'B')`;
    expect(await botOperatorRefusal(admin("OPS@a.test"))).toBeNull();
  });

  it("refuses a member outright", async () => {
    expect(await botOperatorRefusal({ ...admin("m@a.test"), role: "member" })).toBe(BOT_OPERATOR_ONLY);
  });
});
