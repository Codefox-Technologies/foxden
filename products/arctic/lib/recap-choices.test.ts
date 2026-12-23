import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createTestDatabase } from "../tests/pg";

/** The recap mails are chosen beside the topics (Admin's page, or the bell of an Arctic alone), on the person's own row. */
const mail = vi.hoisted(() => ({ on: true }));
vi.mock("server-only", () => ({}));
vi.mock("./email", async (real) => ({ ...(await real<object>()), emailConfigured: () => mail.on }));

const testDb = await createTestDatabase();
const db = await import("./db");
const { inbox, inboxConn } = await import("./notifications");
await db.applySchema();
const sql = db.getDb()!;
afterAll(() => testDb.drop());

const chosen = async (user: string) => Object.fromEntries(((await inbox.preferences(inboxConn(), user)).extras ?? []).map((e) => [e.id, e.value]));

beforeAll(async () => {
  await sql`insert into organizations (id, domain, name) values ('org_acme', 'acme.test', 'Acme')`;
  for (const who of ["ada", "sam"]) await sql`insert into users (id, email, name, org_id, role) values (${`u_${who}`}, ${`${who}@acme.test`}, ${who}, 'org_acme', 'member')`;
});

it("are off until the person turns one on, which changes that one and nobody else's", async () => {
  expect(await chosen("u_ada")).toEqual({ recap: "off", "recap-invitees": "off" });
  await inbox.applyPreferences(inboxConn(), "u_ada", { email: {}, inbox: {}, extras: { recap: "on" } });
  expect(await chosen("u_ada")).toEqual({ recap: "on", "recap-invitees": "off" });
  expect(await chosen("u_sam")).toEqual({ recap: "off", "recap-invitees": "off" });
});

it("are not offered where no mail can be sent", async () => {
  mail.on = false;
  expect(await chosen("u_ada")).toEqual({});
  mail.on = true;
});
