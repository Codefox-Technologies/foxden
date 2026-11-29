import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DELETE as clearRoute, GET as listRoute } from "@/app/api/notifications/route";
import { POST as readRoute } from "@/app/api/notifications/read/route";
import { GET as preferencesGet, PATCH as preferencesPatch } from "@/app/api/notifications/preferences/route";
import { applyPreferences } from "@/lib/domain/notification-preferences";
import { processStaffNotificationEmails } from "@/lib/email/staff-notifications";
import { login, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants, inboxes } from "@/lib/db/schema";
import { listNotifications, notify } from "@/lib/domain/notifications";
import { getConversation, updateConversation } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * The bell's feed (migration 0033): each event writes one row per person who should hear about it, in the event's own
 * transaction, never to the person who acted, never to an agent principal or someone who cannot see the inbox; and
 * the routes only ever read or change the caller's own rows.
 */

const INBOX = "00000000-0000-4000-8000-000000000001";
const ORIGIN = "https://chat.example.test";
let db: Database;
let close: () => Promise<void>;
let admin: StaffUser;
let lena: StaffUser;
let omar: StaffUser;
let outsider: StaffUser;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = ORIGIN;
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => close?.());
beforeEach(async () => {
  await resetTestDatabase();
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Admin", role: "admin" });
  lena = await provisionUser(db, { email: "lena@example.test", password: "lena-password-123", name: "Lena Ortiz", role: "member" });
  omar = await provisionUser(db, { email: "omar@example.test", password: "omar-password-123", name: "Omar", role: "member" });
  outsider = await provisionUser(db, { email: "out@example.test", password: "out-password-1234", name: "Outsider", role: "member" });
  const other = randomUUID();
  await db.insert(inboxes).values({ id: other, name: "Elsewhere", slug: "elsewhere" });
  await db.insert(inboxGrants).values([
    { inboxId: INBOX, userId: lena.id },
    { inboxId: INBOX, userId: omar.id },
    { inboxId: other, userId: outsider.id },
  ]);
});

const kinds = async (user: StaffUser) => (await listNotifications(db, user)).map((row) => row.kind);

async function visitorStarts(body = "Where is my order?") {
  const { token } = await startVisitorSession(db, { inboxSlug: "general", name: "Maya Patel" });
  const sent = await sendVisitorMessage(db, token, { body, requestId: randomUUID() });
  return { token, conversationId: sent.id! };
}

describe("what notifies, and whom", () => {
  it("a new conversation tells everyone who can see the inbox, and nobody else", async () => {
    const { conversationId } = await visitorStarts();
    for (const user of [admin, lena, omar]) expect(await kinds(user)).toEqual(["conversation_new"]);
    expect(await kinds(outsider)).toEqual([]);
    const [row] = await listNotifications(db, lena);
    expect(row).toMatchObject({ conversationId, actorName: "Maya Patel", text: "Maya Patel started a conversation", subject: "Where is my order?", inboxName: expect.any(String), readAt: null });
  });

  it("never writes to an agent principal or a disabled account", async () => {
    await db.execute(sql`update users set kind = 'agent' where id = ${omar.id}`);
    await db.execute(sql`update users set status = 'deactivated' where id = ${lena.id}`);
    await visitorStarts();
    const rows = await db.execute(sql`select user_id from staff_notifications`);
    expect(rows.map((row) => row.user_id)).toEqual([admin.id]);
  });

  it("rolls back with the event it reports", async () => {
    const { conversationId } = await visitorStarts();
    await db.execute(sql`delete from staff_notifications`);
    const current = await getConversation(db, admin, conversationId);
    await expect(updateConversation(db, admin, conversationId, { expectedVersion: current.version + 5, assigneeId: lena.id })).rejects.toMatchObject({ status: 409 });
    expect(await kinds(lena)).toEqual([]);
  });
});

describe("the routes", () => {
  async function as(user: StaffUser, password: string) {
    const session = await login(db, { email: user.email, password });
    const headers = { cookie: `communications_session=${encodeURIComponent(session.token)}`, origin: ORIGIN, "content-type": "application/json", "X-Communications-User": user.id };
    return {
      list: async () => (await (await listRoute(new Request(`${ORIGIN}/api/notifications`, { headers }))).json()).data as { id: string; readAt: string | null }[],
      read: (body: object) => readRoute(new Request(`${ORIGIN}/api/notifications/read`, { method: "POST", headers, body: JSON.stringify(body) })),
      clear: (body: object) => clearRoute(new Request(`${ORIGIN}/api/notifications`, { method: "DELETE", headers, body: JSON.stringify(body) })),
      headers,
    };
  }

  it("read and clear touch only the caller's own rows", async () => {
    await visitorStarts("First");
    await visitorStarts("Second");
    const l = await as(lena, "lena-password-123");
    const o = await as(omar, "omar-password-123");
    const [first, second] = await l.list();
    const omars = await o.list();

    // Lena's ids from Omar's session change nothing.
    expect(await (await o.read({ ids: [first!.id] })).json()).toEqual({ data: { marked: 0 } });
    expect(await (await o.clear({ ids: [first!.id] })).json()).toEqual({ data: { cleared: 0 } });
    expect((await l.list()).every((row) => row.readAt === null)).toBe(true);

    expect(await (await l.read({ ids: [first!.id] })).json()).toEqual({ data: { marked: 1 } });
    expect((await l.list()).find((row) => row.id === first!.id)?.readAt).toEqual(expect.any(String));
    expect(await (await l.read({})).json()).toEqual({ data: { marked: 1 } });
    expect(await (await l.clear({ ids: [second!.id] })).json()).toEqual({ data: { cleared: 1 } });
    expect(await (await l.clear({})).json()).toEqual({ data: { cleared: 1 } });
    expect(await l.list()).toEqual([]);
    expect(await o.list()).toHaveLength(omars.length);
  });

  it("refuses a cross-origin write and a malformed id", async () => {
    const l = await as(lena, "lena-password-123");
    const foreign = await readRoute(new Request(`${ORIGIN}/api/notifications/read`, { method: "POST", headers: { ...l.headers, origin: "https://evil.example.test" }, body: "{}" }));
    expect(foreign.status).toBe(403);
    expect((await l.read({ ids: ["not-a-uuid"] })).status).toBe(400);
    expect((await listRoute(new Request(`${ORIGIN}/api/notifications`))).status).toBe(401);
  });

  it("requires the staff guard on read and clear, as every staff write does, and not on the feed", async () => {
    await visitorStarts("Guarded");
    const l = await as(lena, "lena-password-123");
    const { "X-Communications-User": _guard, ...unguarded } = l.headers;
    const post = (headers: Record<string, string>) => readRoute(new Request(`${ORIGIN}/api/notifications/read`, { method: "POST", headers, body: "{}" }));
    const del = (headers: Record<string, string>) => clearRoute(new Request(`${ORIGIN}/api/notifications`, { method: "DELETE", headers, body: "{}" }));
    expect((await post(unguarded)).status).toBe(409);
    expect((await del(unguarded)).status).toBe(409);
    expect((await post({ ...l.headers, "X-Communications-User": omar.id })).status).toBe(409);
    expect((await del({ ...l.headers, "X-Communications-User": omar.id })).status).toBe(409);
    // Nothing was read or cleared by the refused writes; the feed itself still answers without the header.
    const feed = await listRoute(new Request(`${ORIGIN}/api/notifications`, { headers: unguarded }));
    expect(feed.status).toBe(200);
    expect(((await feed.json()).data as { readAt: string | null }[]).some((row) => row.readAt === null)).toBe(true);
  });
});

describe("each person's settings (migration 0034)", () => {
  async function prefs(user: StaffUser, password: string) {
    const session = await login(db, { email: user.email, password });
    const headers = { cookie: `communications_session=${encodeURIComponent(session.token)}`, origin: ORIGIN, "content-type": "application/json", "X-Communications-User": user.id };
    return {
      headers,
      get: () => preferencesGet(new Request(`${ORIGIN}/api/notifications/preferences`, { headers })),
      patch: (body: unknown, extra: Record<string, string> = {}) =>
        preferencesPatch(new Request(`${ORIGIN}/api/notifications/preferences`, { method: "PATCH", headers: { ...headers, ...extra }, body: JSON.stringify(body) })),
    };
  }
  const queued = async () => (await db.execute(sql`select user_id, kind from staff_notification_emails order by created_at, user_id`)) as unknown as { user_id: string; kind: string }[];

  it("refuses a cross-origin change, a digest, an unknown topic and an empty change", async () => {
    const l = await prefs(lena, "lena-password-123");
    expect((await l.patch({ choices: { note_mention: "now" } }, { origin: "https://evil.example.test" })).status).toBe(403);
    expect((await l.patch({ choices: { note_mention: "digest" } })).status).toBe(400);
    expect((await l.patch({ choices: { nope: "now" } })).status).toBe(400);
    expect((await l.patch({})).status).toBe(400);
    // A write, so the staff guard is required, as on read and clear.
    const { "X-Communications-User": _guard, ...unguarded } = l.headers;
    expect((await preferencesPatch(new Request(`${ORIGIN}/api/notifications/preferences`, { method: "PATCH", headers: unguarded, body: JSON.stringify({ choices: { note_mention: "now" } }) }))).status).toBe(409);
    expect((await l.patch({ choices: { note_mention: "now" } }, { "X-Communications-User": omar.id })).status).toBe(409);
  });

  it("emails someone who turned email on while an unread row sat in their bell, and only once for it", async () => {
    const { conversationId } = await visitorStarts();
    const mention = () => notify(db, { kind: "note_mention", conversationId, actorName: "Admin", actorUserId: admin.id, to: [lena.id] });
    await mention();
    expect(await queued()).toEqual([]);
    // Unread, and never mailed: the first mention after turning email on is mailed.
    await applyPreferences(db, lena.id, { email: { note_mention: "now" }, inbox: {} });
    await mention();
    expect(await queued()).toEqual([{ user_id: lena.id, kind: "note_mention" }]);
    // Mailed about the row still unread: another mention adds no second email and no second row.
    await mention();
    expect(await queued()).toHaveLength(1);
    expect((await kinds(lena)).filter((kind) => kind === "note_mention")).toHaveLength(1);
  });

  it("the worker sends each queued email once, and records a recipient who lost access instead of mailing them", async () => {
    await applyPreferences(db, lena.id, { email: { conversation_new: "now" }, inbox: {} });
    await applyPreferences(db, omar.id, { email: { conversation_new: "now" }, inbox: {} });
    await visitorStarts();
    await db.execute(sql`delete from inbox_grants where user_id = ${omar.id}`);
    const sent: { to: string; subject: string }[] = [];
    const send = async (message: { to: string; subject: string }) => void sent.push(message);
    expect(await processStaffNotificationEmails(db, send)).toBe(1);
    expect(sent).toEqual([expect.objectContaining({ to: lena.email, subject: "Maya Patel started a conversation: Where is my order?" })]);
    expect(await processStaffNotificationEmails(db, send)).toBe(0);
    const rows = await db.execute(sql`select user_id, last_error from staff_notification_emails where sent_at is not null`);
    expect(rows.find((row) => row.user_id === omar.id)?.last_error).toBe("recipient_ineligible");
  });
});
