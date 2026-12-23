import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CULPEO_SUPPORT_MAX_CONVERSATIONS, CULPEO_SUPPORT_RECENT_DAYS, culpeoSupportResponseSchema } from "@codefox/shared/contracts/culpeo-fennec.ts";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { getConversation } from "@/lib/domain/staff";
import { supportForFennec } from "@/lib/fennec-support";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * What Culpeo tells Fennec for the Support card on a contact's or a company's page: the conversations of the people
 * Fennec names by email, open ones first, then the recently resolved, and never a word of a message. And the
 * composer's "Call with Cape" link on a WhatsApp conversation, read with the conversation.
 */
const INBOX = "00000000-0000-4000-8000-000000000001";
const BASE = "https://chat.example.test";

let db: Database;
let close: () => Promise<void>;
let owner: StaffUser;

async function contact(name: string, email: string | null): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`insert into contacts (id, name, email) values (${id}, ${name}, ${email})`);
  return id;
}

async function conversation(contactId: string, over: { subject?: string; status?: string; daysAgo?: number; assigneeId?: string | null; handledBy?: string } = {}): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    insert into conversations (id, inbox_id, contact_id, subject, preview, status, assignee_id, handled_by, updated_at)
    values (${id}, ${INBOX}, ${contactId}, ${over.subject ?? "Do you ship to Durban?"}, 'the last thing said, which never leaves', ${over.status ?? "open"},
      ${over.assigneeId ?? null}, ${over.handledBy ?? "people"}, now() - ${`${over.daysAgo ?? 0} days`}::interval)`);
  await db.execute(sql`
    insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id)
    values (${randomUUID()}, ${id}, 'note', 'a note that never leaves', ${owner.name}, ${owner.id}, ${randomUUID()})`);
  return id;
}

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = BASE;
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
beforeEach(async () => {
  await resetTestDatabase();
  owner = await provisionUser(db, { email: "owner@example.test", name: "Thandi", password: "long-password-one", role: "admin" });
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => close?.());

describe("what Culpeo tells Fennec about a person's conversations", () => {
  it("says nothing for an address nobody here wrote from", async () => {
    await conversation(await contact("Jane", "jane@acme.test"));
    expect(await supportForFennec(db, "owner@example.test", ["nobody@acme.test"], BASE)).toEqual({ conversations: [], open: 0, more: 0 });
  });

  it("lists the open ones first, then the recently resolved, with who has each, and leaves the old ones out", async () => {
    const jane = await contact("Jane", "jane@acme.test");
    const sam = await contact("Sam", "sam@acme.test");
    await contact("No address", null);
    const other = await contact("Someone else", "else@other.test");
    const resolved = await conversation(jane, { subject: "Invoice copy", status: "resolved", daysAgo: 2 });
    const waiting = await conversation(sam, { subject: "Refund\n  for order 12", status: "waiting", daysAgo: 5, assigneeId: owner.id });
    const open = await conversation(jane, { subject: "Do you ship to Durban?", status: "open", daysAgo: 1, handledBy: "agent" });
    // Resolved before the window: gone from the card. Open for longer than the window: still there.
    await conversation(jane, { subject: "Last year's question", status: "resolved", daysAgo: CULPEO_SUPPORT_RECENT_DAYS + 5 });
    const longOpen = await conversation(sam, { subject: "Still waiting on us", status: "open", daysAgo: CULPEO_SUPPORT_RECENT_DAYS + 30 });
    await conversation(other, { subject: "Not theirs" });

    const answer = await supportForFennec(db, "owner@example.test", ["Jane@Acme.test", "sam@acme.test"], BASE);
    expect(culpeoSupportResponseSchema.safeParse(answer).success).toBe(true);
    expect(answer.open).toBe(3);
    expect(answer.more).toBe(0);
    expect(answer.conversations.map((c) => ({ ...c, lastActivityAt: typeof c.lastActivityAt }))).toEqual([
      { id: open, email: "jane@acme.test", emailVerified: false, subject: "Do you ship to Durban?", status: "open", inbox: "General", lastActivityAt: "string", assignee: null, agent: true, url: `${BASE}/inbox?conversation=${open}` },
      { id: waiting, email: "sam@acme.test", emailVerified: false, subject: "Refund for order 12", status: "waiting", inbox: "General", lastActivityAt: "string", assignee: "Thandi", agent: false, url: `${BASE}/inbox?conversation=${waiting}` },
      { id: longOpen, email: "sam@acme.test", emailVerified: false, subject: "Still waiting on us", status: "open", inbox: "General", lastActivityAt: "string", assignee: null, agent: false, url: `${BASE}/inbox?conversation=${longOpen}` },
      { id: resolved, email: "jane@acme.test", emailVerified: false, subject: "Invoice copy", status: "resolved", inbox: "General", lastActivityAt: "string", assignee: null, agent: false, url: `${BASE}/inbox?conversation=${resolved}` },
    ]);
    // Never a word of a message, a note or the preview.
    expect(JSON.stringify(answer)).not.toMatch(/never leaves/);
  });

  it("counts what they started since a day, when asked, whatever became of it", async () => {
    const jane = await contact("Jane", "jane@acme.test");
    const old = await conversation(jane, { status: "resolved", daysAgo: 200 });
    await db.execute(sql`update conversations set created_at = now() - interval '300 days' where id = ${old}`);
    const mid = await conversation(jane, { status: "resolved", daysAgo: 150 });
    await db.execute(sql`update conversations set created_at = now() - interval '160 days' where id = ${mid}`);
    await conversation(jane);
    const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
    const answer = await supportForFennec(db, "owner@example.test", ["jane@acme.test"], BASE, since);
    expect(culpeoSupportResponseSchema.parse(answer)).toMatchObject({ started: 2, open: 1, conversations: [{ status: "open" }] });
    expect(await supportForFennec(db, "owner@example.test", ["jane@acme.test"], BASE)).not.toHaveProperty("started");
    // Somebody with no place here is told nothing, the count included.
    expect(await supportForFennec(db, "nobody@example.test", ["jane@acme.test"], BASE, since)).toEqual({ conversations: [], open: 0, more: 0 });
  });

  it("says which addresses are verified", async () => {
    const jane = await contact("Jane", "jane@acme.test");
    await db.execute(sql`update contacts set email_verified = true where id = ${jane}`);
    await conversation(jane);
    expect((await supportForFennec(db, "owner@example.test", ["jane@acme.test"], BASE)).conversations.map((c) => c.emailVerified)).toEqual([true]);
  });

  it("caps the list and counts what is past the cap", async () => {
    const jane = await contact("Jane", "jane@acme.test");
    for (let i = 0; i < CULPEO_SUPPORT_MAX_CONVERSATIONS + 2; i += 1) await conversation(jane, { subject: `Question ${i}`, daysAgo: i });
    await conversation(jane, { subject: "Done", status: "resolved", daysAgo: 1 });
    const answer = await supportForFennec(db, "owner@example.test", ["jane@acme.test"], BASE);
    expect(culpeoSupportResponseSchema.safeParse(answer).success).toBe(true);
    expect(answer.conversations).toHaveLength(CULPEO_SUPPORT_MAX_CONVERSATIONS);
    expect(answer.conversations.every((c) => c.status === "open")).toBe(true);
    expect(answer.conversations[0]!.subject).toBe("Question 0");
    expect(answer.open).toBe(CULPEO_SUPPORT_MAX_CONVERSATIONS + 2);
    expect(answer.more).toBe(3);
  });

  it("answers what the reader may open here: their inboxes, and nothing to somebody unknown or switched off", async () => {
    const jane = await contact("Jane", "jane@acme.test");
    await conversation(jane);
    const nothing = { conversations: [], open: 0, more: 0 };
    const member = await provisionUser(db, { email: "member@example.test", name: "Sipho", password: "long-password-two", role: "member" });
    await db.execute(sql`delete from inbox_grants where user_id = ${member.id}`);
    expect(await supportForFennec(db, "member@example.test", ["jane@acme.test"], BASE)).toEqual(nothing);
    await db.execute(sql`insert into inbox_grants (inbox_id, user_id) values (${INBOX}, ${member.id})`);
    expect(await supportForFennec(db, "Member@Example.test", ["jane@acme.test"], BASE)).toMatchObject({ conversations: [{ email: "jane@acme.test" }], open: 1 });
    await db.execute(sql`update users set status = 'deactivated' where id = ${member.id}`);
    expect(await supportForFennec(db, "member@example.test", ["jane@acme.test"], BASE)).toEqual(nothing);
    expect(await supportForFennec(db, "nobody@example.test", ["jane@acme.test"], BASE)).toEqual(nothing);
  });
});

describe("the composer's Call with Cape link", () => {
  async function whatsapp(number: string): Promise<string> {
    const jane = await contact("Jane", null);
    await db.execute(sql`insert into channel_identities (id, inbox_id, contact_id, channel, external_id) values (${randomUUID()}, ${INBOX}, ${jane}, 'whatsapp', ${number})`);
    return conversation(jane);
  }

  it("hands a WhatsApp visitor's number to the Cape this Culpeo knows", async () => {
    vi.stubEnv("CAPE_ORIGIN", "https://calls.example.test");
    const id = await whatsapp("447700900123");
    expect((await getConversation(db, owner, id)).callUrl).toBe("https://calls.example.test/console/dial?to=%2B447700900123");
  });

  it("is not offered while no Cape is known here, or on a conversation with no number", async () => {
    const id = await whatsapp("447700900123");
    expect((await getConversation(db, owner, id)).callUrl).toBeNull();
    vi.stubEnv("CAPE_ORIGIN", "https://calls.example.test");
    const web = await conversation(await contact("Sam", "sam@acme.test"));
    expect((await getConversation(db, owner, web)).callUrl).toBeNull();
  });
});
