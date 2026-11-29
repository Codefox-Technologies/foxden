import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { createInboxChannel, inboxChannelState, listInboxChannels, updateInboxChannel } from "@/lib/domain/inboxes";
import { listChannels } from "@/lib/domain/channels";
import { getVisitorConversation, restartVisitorSession, startVisitorSession } from "@/lib/domain/visitor";
import { inboxGrants } from "@/lib/db/schema";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * Chat channels: the only way to make an inbox outside the install script, and the address it answers at.
 *
 * The address is the point. `/chat/<slug>` is what an operator puts behind a "Contact us" link, so what is
 * guarded here is that the slug cannot become something a person cannot read or type, that it cannot collide
 * with a channel already using it, and that the full address comes from the server's `BASE_URL` rather than
 * being assembled by whichever browser happened to ask.
 */
let connection: { db: Database; close: () => Promise<void> };
let db: Database;
let admin: StaffUser;
let member: StaffUser;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = "https://chat.example.test";
  process.env.ORG_NAME = "Example team";
  await prepareTestDatabase();
  connection = createDatabase(TEST_DATABASE_URL);
  db = connection.db;
});

afterAll(async () => {
  await connection.close();
});

beforeEach(async () => {
  await resetTestDatabase();
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Ana Ruiz", role: "admin" });
  member = await provisionUser(db, { email: "member@example.test", password: "member-password-12", name: "Ben Member", role: "member" });
});

describe("chat channels", () => {
  it("creates one with the address people are sent to, and audits who made it", async () => {
    const channel = await createInboxChannel(db, admin, { name: "Support", slug: "support" });
    expect(channel).toMatchObject({ name: "Support", slug: "support" });
    // From BASE_URL, not from a browser's origin: an instance behind a different public name must still hand
    // out a link that works for the people it is given to.
    expect(channel.chatUrl).toBe("https://chat.example.test/chat/support");
    expect((await db.execute(sql`select action, inbox_id, actor_user_id from audit_events`))).toEqual([
      { action: "inbox_created", inbox_id: channel.id, actor_user_id: admin.id },
    ]);
  });

  it("refuses an address a person could not read back, and says what is allowed", async () => {
    for (const slug of ["with space", "Trailing-", "-leading", "double--hyphen", "under_score", "piñata", ""]) {
      await expect(createInboxChannel(db, admin, { name: "Support", slug })).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining("lowercase letters"),
      });
    }
  });

  it("refuses an address already in use, naming the channel that holds it", async () => {
    await createInboxChannel(db, admin, { name: "Support", slug: "support" });
    await expect(createInboxChannel(db, admin, { name: "Second Line", slug: "support" })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("Support"),
    });
    // The refusal leaves nothing behind: still the one channel at that address, and only its own audit row.
    expect((await db.execute(sql`select name from inboxes where slug = 'support'`))).toEqual([{ name: "Support" }]);
    expect((await db.execute(sql`select count(*)::int as n from audit_events`))[0]).toEqual({ n: 1 });
  });

  it("refuses a name that is only whitespace", async () => {
    await expect(createInboxChannel(db, admin, { name: "   ", slug: "support" })).rejects.toMatchObject({ status: 400 });
  });

  it("is an administrator's act", async () => {
    await expect(createInboxChannel(db, member, { name: "Support", slug: "support" })).rejects.toMatchObject({ status: 403 });
    expect((await db.execute(sql`select id from inboxes where slug = 'support'`))).toEqual([]);
  });

  it("shows an administrator every channel and a member only the granted ones", async () => {
    const support = await createInboxChannel(db, admin, { name: "Support", slug: "support" });
    await createInboxChannel(db, admin, { name: "Sales", slug: "sales" });
    await db.insert(inboxGrants).values({ inboxId: support.id, userId: member.id });

    // "general" is the inbox every test database is seeded with; an administrator sees it too.
    expect((await listInboxChannels(db, admin)).map((i) => i.slug)).toEqual(["general", "sales", "support"]);
    expect((await listInboxChannels(db, member)).map((i) => i.slug)).toEqual(["support"]);
  });
});

/**
 * Managing a channel after it exists.
 *
 * Creating one was the whole feature until now, which left an operator with a one-way door: a channel could be
 * made and then never renamed, never turned off, and never measured. What is guarded here is the three levers
 * that close that loop, and the two things that must survive all three — the address, because it is the
 * uniqueness constraint and the half of a link somebody already has, and the conversations, because they
 * cascade from the inbox row and a retirement that touched them would be a delete wearing a softer word.
 */
describe("managing a chat channel", () => {
  const visitor = (slug: string) => startVisitorSession(db, { inboxSlug: slug, name: "Visitor" });

  it("renames one without touching its address, and audits the rename", async () => {
    const channel = await createInboxChannel(db, admin, { name: "Support", slug: "support" });
    const renamed = await updateInboxChannel(db, admin, { id: channel.id, name: "  Second Line  " });
    expect(renamed).toMatchObject({ id: channel.id, name: "Second Line", slug: "support", chatUrl: channel.chatUrl });
    expect(await db.execute(sql`select action, details from audit_events where action = 'inbox_updated'`))
      .toEqual([{ action: "inbox_updated", details: { name: "Second Line" } }]);
    // The same rules as creating one, in one place: a blank name and an over-long one are refused the same way.
    await expect(updateInboxChannel(db, admin, { id: channel.id, name: "   " })).rejects.toMatchObject({ status: 400 });
    await expect(updateInboxChannel(db, admin, { id: channel.id, name: "x".repeat(121) })).rejects.toMatchObject({ status: 400 });
  });

  it("closes an address to new conversations and opens it again, keeping the ones it has", async () => {
    const channel = await createInboxChannel(db, admin, { name: "Support", slug: "support" });
    await visitor("support");

    const closed = await updateInboxChannel(db, admin, { id: channel.id, retired: true });
    expect(closed.retiredAt).toEqual(expect.any(String));
    // 410 and not 404: the address is not wrong, it is closed, and the copy a visitor is shown after a 404 would
    // send them hunting for a typo.
    await expect(visitor("support")).rejects.toMatchObject({ code: "inbox_retired", status: 410 });
    // Nothing the channel already held moved: the session, its identity and its contact are all still there,
    // which is the whole reason this is a nullable timestamp rather than a delete.
    expect(await db.execute(sql`select count(*)::int as n from visitor_sessions where inbox_id = ${channel.id}`)).toEqual([{ n: 1 }]);

    const reopened = await updateInboxChannel(db, admin, { id: channel.id, retired: false });
    expect(reopened.retiredAt).toBeNull();
    await expect(visitor("support")).resolves.toMatchObject({ token: expect.any(String) });
  });

  it("refuses the other door a new conversation comes through, a restart", async () => {
    const channel = await createInboxChannel(db, admin, { name: "Support", slug: "support" });
    const session = await visitor("support");
    await updateInboxChannel(db, admin, { id: channel.id, retired: true });
    // A restart carries no conversation, so the next message would make one — the same thing a new session does,
    // reached from a stale tab rather than the address. Reading and answering the thread the visitor already has
    // is what a retirement leaves alone.
    await expect(restartVisitorSession(db, session.token)).rejects.toMatchObject({ code: "inbox_retired", status: 410 });
    await expect(getVisitorConversation(db, session.token)).resolves.toMatchObject({ sessionId: session.sessionId });
  });

  it("is an administrator's act, and refuses a channel that does not exist or a change that is not one", async () => {
    const channel = await createInboxChannel(db, admin, { name: "Support", slug: "support" });
    await db.insert(inboxGrants).values({ inboxId: channel.id, userId: member.id });
    await expect(updateInboxChannel(db, member, { id: channel.id, retired: true })).rejects.toMatchObject({ status: 403 });
    await expect(updateInboxChannel(db, admin, { id: randomUUID(), name: "Nowhere" })).rejects.toMatchObject({ status: 404 });
    await expect(updateInboxChannel(db, admin, { id: channel.id })).rejects.toMatchObject({ status: 400 });
    expect(await db.execute(sql`select retired_at from inboxes where id = ${channel.id}`)).toEqual([{ retired_at: null }]);
  });

  it("tells the hosted page whether an address still answers", async () => {
    const channel = await createInboxChannel(db, admin, { name: "Support", slug: "support" });
    // By slug and with no actor, the way `/chat/<slug>` resolves everything else it renders. An address no
    // channel holds is undefined, which that page already renders as a wrong address rather than a closed one.
    expect(await inboxChannelState(db, "SUPPORT")).toEqual({ retiredAt: null });
    expect(await inboxChannelState(db, "nobody-here")).toBeUndefined();
    await updateInboxChannel(db, admin, { id: channel.id, retired: true });
    expect(await inboxChannelState(db, "support")).toEqual({ retiredAt: expect.any(String) });
  });

  it("draws no WhatsApp line while the connector is off, even for a number routed before", async () => {
    const created = await createInboxChannel(db, admin, { name: "Sales", slug: "sales" });
    await db.execute(sql`insert into whatsapp_connections (id, phone_number_id, display_number, inbox_id) values (${randomUUID()}, '1234567890', '+1 555 0100', ${created.id}::uuid)`);
    const overview = await listChannels(db, admin);
    expect(overview.inboxes.find((inbox) => inbox.id === created.id)?.whatsapp).toBeNull();
    expect(overview.unrouted.whatsapp).toBeNull();
  });
});
