import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "@/lib/db/client";
import { provisionUser } from "@/lib/auth/service";
import { removeSampleConversations, seedSampleConversations } from "@/scripts/sample-data";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * The sample-data seeder, which is the one script here written to be run against a live inbox.
 *
 * So what is guarded is not "does it insert rows" but the three properties that make running it
 * somewhere real defensible: it refuses a slug that does not exist rather than inventing a channel,
 * a second run changes nothing, and `--remove` takes back exactly what it put in and leaves
 * everything else — including a real conversation sitting in the same inbox — untouched.
 */
let connection: { db: Database; close: () => Promise<void> };
let db: Database;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = "https://chat.example.test";
  process.env.ORG_NAME = "Example team";
  await prepareTestDatabase();
  connection = createDatabase(TEST_DATABASE_URL);
  db = connection.db;
});

beforeEach(async () => {
  await resetTestDatabase();
});

afterAll(async () => {
  await connection?.close();
});

const counts = async () => {
  const rows = await db.execute(sql`
    select
      (select count(*)::int from conversations) as conversations,
      (select count(*)::int from messages) as messages,
      (select count(*)::int from contacts) as contacts`);
  return rows[0] as { conversations: number; messages: number; contacts: number };
};

let staffEmail: string;

describe("the sample-data seeder", () => {
  beforeEach(async () => {
    const author = await provisionUser(db, {
      email: "author@example.test", name: "Sam Author", password: "a-long-enough-password", role: "admin",
    });
    staffEmail = author.email;
  });

  it("refuses a slug no inbox answers at, and writes nothing", async () => {
    await expect(seedSampleConversations(db, "no-such-channel", staffEmail)).rejects.toThrow(/No inbox with slug/);
    expect(await counts()).toMatchObject({ conversations: 0, messages: 0, contacts: 0 });
  });

  it("changes nothing on a second run", async () => {
    const first = await seedSampleConversations(db, "general", staffEmail);
    const before = await counts();
    const second = await seedSampleConversations(db, "general", staffEmail);
    expect(second).toEqual(first);
    expect(await counts()).toEqual(before);
  });

  it("removes exactly what it inserted, and leaves a real conversation alone", async () => {
    await seedSampleConversations(db, "general", staffEmail);

    // A conversation this script did not create, in the same inbox, with its own contact.
    await db.execute(sql`
      insert into contacts (id, name, email, email_verified)
      values ('11111111-1111-4111-8111-111111111111'::uuid, 'A real visitor', null, false)`);
    await db.execute(sql`
      insert into conversations (id, inbox_id, contact_id, subject, preview, status)
      values ('22222222-2222-4222-8222-222222222222'::uuid,
              '00000000-0000-4000-8000-000000000001'::uuid,
              '11111111-1111-4111-8111-111111111111'::uuid, 'Real', 'Real', 'open')`);

    await removeSampleConversations(db);

    const after = await counts();
    expect(after).toMatchObject({ conversations: 1, messages: 0, contacts: 1 });
    const left = await db.execute(sql`select subject from conversations`);
    expect(left.map((r) => (r as { subject: string }).subject)).toEqual(["Real"]);
  });
});
