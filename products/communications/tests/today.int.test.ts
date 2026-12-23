import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { readTodayAnswer } from "@codefox/shared/contracts/today.ts";
import { todayRead } from "@codefox/shared/suite/admin-messages.ts";
import { adminAsks } from "@codefox/shared/testing/suite-door.ts";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/** A person's waiting conversations for the suite's Today page, through the route Admin asks and a real database. */
const SECRET = "culpeo-feed-secret-0123456789abcdef-0123";
const INBOX = "00000000-0000-4000-8000-000000000001";
let db: Database;
let close: () => Promise<void>;
let admin: ReturnType<typeof adminAsks>;
let ada: StaffUser, sam: StaffUser;

const ask = (user: string, secret = SECRET) => admin(todayRead, { user, zone: "UTC" }, secret);
const read = async (user: string) => readTodayAnswer(await (await ask(user)).json())!;

async function conversation(over: { assignee?: string | null; hours?: number | null; status?: string; handledBy?: string; inbox?: string } = {}): Promise<string> {
  const [id, contact] = [randomUUID(), randomUUID()];
  const hours = over.hours === undefined ? 1 : over.hours;
  await db.execute(sql`insert into contacts (id, name) values (${contact}, 'Jane')`);
  await db.execute(sql`
    insert into conversations (id, inbox_id, contact_id, subject, preview, status, assignee_id, handled_by, waiting_since)
    values (${id}, ${over.inbox ?? INBOX}, ${contact}, 'Refund', 'words that never leave', ${over.status ?? "waiting"}, ${over.assignee === undefined ? ada.id : over.assignee},
      ${over.handledBy ?? "people"}, ${hours === null ? null : sql`now() - ${`${hours} hours`}::interval`})`);
  return id;
}

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = "https://support.example.test";
  process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
  admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "communications", SECRET);
});
beforeEach(async () => {
  await resetTestDatabase();
  const person = (name: string, role: "admin" | "member") => provisionUser(db, { email: `${name}@example.test`, name, password: "a-fixture-password", role });
  sam = await person("sam", "admin");
  ada = await person("ada", "member");
});
afterAll(() => close());

it("refuses a request Admin did not sign", async () => {
  expect((await ask(ada.id, "another-secret-0123456789abcdef-01234")).status).toBe(401);
});

it("answers what is assigned to a person and waits for a reply, longest first, and nobody else's or the team's", async () => {
  const recent = await conversation({ hours: 1 });
  const old = await conversation({ hours: 50, status: "open" });
  await conversation({ hours: null });
  await conversation({ status: "resolved" });
  await conversation({ handledBy: "agent" });
  await conversation({ assignee: null });
  await conversation({ assignee: sam.id });
  // An inbox they were taken out of since: assigned still, but no longer theirs to open.
  const closed = randomUUID();
  await db.execute(sql`insert into inboxes (id, name, slug) values (${closed}, 'Legal', 'legal')`);
  await conversation({ inbox: closed });
  const { items, more } = await read(ada.id);
  expect(items.map((i) => i.id)).toEqual([old, recent]);
  expect(more).toBe(0);
  expect(items[0]).toMatchObject({ kind: "reply", title: "Reply to Jane", detail: "Refund", at: null, due: null, overdue: false, href: `/inbox?conversation=${old}` });
  expect(JSON.stringify(items)).not.toContain("never leave");
  await db.execute(sql`update users set status = 'deactivated' where id = ${ada.id}`);
  expect((await read(ada.id)).items).toEqual([]);
});

it("says how many it leaves out past the fifty an answer holds", async () => {
  for (let i = 0; i < 53; i++) await conversation({ hours: i + 1 });
  const { items, more } = await read(ada.id);
  expect([items.length, more]).toEqual([50, 3]);
});
