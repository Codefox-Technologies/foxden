import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "@/lib/db/client";
import { getVisitorConversation, markSeen, sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { processReplyEmails, type Sender } from "@/lib/email/reply-notifications";
import { signLink } from "@/lib/email/links";
import type { EmailMessage } from "@/lib/email/transport";
import { GET as resumeRoute } from "@/app/chat/[slug]/resume/route";
import { POST as stopRoute } from "@/app/chat/[slug]/email-updates/stop/route";
import { GET as conversationRoute } from "@/app/api/visitor/conversation/route";
import { PUT as emailRoute } from "@/app/api/visitor/email/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

const BASE = "https://chat.example.test";
const SECRET = "a-communications-test-secret-long-enough";
let db: Database;
let close: () => Promise<void>;
let outbox: { message: EmailMessage; displayName: string }[];
const send: Sender = async (message, displayName) => { outbox.push({ message, displayName }); };

beforeAll(async () => {
  process.env.APP_SECRET = SECRET;
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = BASE;
  process.env.COMMUNICATIONS_RESEND_API_KEY = "re_test";
  process.env.COMMUNICATIONS_EMAIL_FROM = "support@example.test";
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => {
  delete process.env.COMMUNICATIONS_RESEND_API_KEY;
  delete process.env.COMMUNICATIONS_EMAIL_FROM;
  await close();
});
beforeEach(async () => {
  await resetTestDatabase();
  outbox = [];
});

async function visitorWithConversation(email?: string) {
  const session = await startVisitorSession(db, { inboxSlug: "general", name: "Ndapewa Shikongo", email });
  const conversation = await sendVisitorMessage(db, session.token, { body: "When does registration close?", requestId: randomUUID() });
  const rows = await db.execute(sql`select contact_id from conversations where id = ${conversation.id}`);
  return { ...session, conversationId: conversation.id!, contactId: String(rows[0]!.contact_id) };
}

async function reply(conversationId: string, body: string, secondsAgo: number, author = "Tokkie"): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    insert into messages (id, conversation_id, kind, body, author_name, request_id, agent_authored, created_at)
    values (${id}, ${conversationId}, 'outgoing', ${body}, ${author}, ${randomUUID()}::uuid, true, clock_timestamp() - make_interval(secs => ${secondsAgo}))`);
  return id;
}

// The live cookie: the last Set-Cookie (a visitor-cookie set is preceded by an expiry of the partitioned variant).
function cookieValue(response: Response): string {
  return (response.headers.getSetCookie().at(-1) ?? "").split(";")[0]!;
}

describe("reply emails", () => {
  it("emails a reply that went unseen for a minute, once, with a link back into the chat", async () => {
    const visitor = await visitorWithConversation("ndapewa@example.test");
    await reply(visitor.conversationId, "Friday at 5pm.", 90);

    expect(await processReplyEmails(db, send)).toBe(1);
    expect(outbox).toHaveLength(1);
    const { message, displayName } = outbox[0]!;
    expect(message.to).toBe("ndapewa@example.test");
    expect(message.subject).toMatch(/^Tokkie \(AI\) from .+ replied to your message$/);
    expect(message.html).toContain("When does registration close?");
    expect(message.html).toContain("Friday at 5pm.");
    expect(message.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/chat\.example\.test\/chat\/general\/email-updates\/stop\?t=/);
    expect(displayName).toBeTruthy();
    expect(message.text).toMatch(/View and reply: https:\/\/chat\.example\.test\/chat\/general\/resume\?t=\S+/);

    expect(await processReplyEmails(db, send)).toBe(0);
    const audit = await db.execute(sql`select action, details from audit_events where conversation_id = ${visitor.conversationId} and action like 'reply_email%'`);
    expect(audit).toEqual([{ action: "reply_email_sent", details: { replies: 1 } }]);
  });

  it("never shows a visitor the address of a staff member Admin holds no name for, in the chat or the email", async () => {
    // provisionCodefoxUser stores such a person under their email; the stored row keeps it for staff screens.
    const visitor = await visitorWithConversation("ndapewa@example.test");
    await reply(visitor.conversationId, "Friday at 5pm.", 90, "jane.doe@school.example");

    const seen = await getVisitorConversation(db, visitor.token);
    expect(seen.messages.find((message) => message.kind === "outgoing")?.authorName).toBe("Support team");
    expect(seen.messages.find((message) => message.kind === "incoming")?.authorName).toBe("Ndapewa Shikongo");
    expect(await processReplyEmails(db, send)).toBe(1);
    const { message } = outbox[0]!;
    expect(message.subject).toMatch(/^Support team \(AI\) from .+ replied to your message$/);
    for (const part of [message.subject, message.html, message.text]) expect(part).not.toContain("jane.doe");
  });

  it("waits out the delay, never mails a reply the visitor already saw, and skips anyone without an address", async () => {
    const visitor = await visitorWithConversation("ndapewa@example.test");
    const fresh = await reply(visitor.conversationId, "Just now", 5);
    expect(await processReplyEmails(db, send)).toBe(0);
    await db.execute(sql`update messages set created_at = created_at - interval '2 minutes' where id = ${fresh}`);
    await markSeen(db, visitor.token, fresh);
    expect(await processReplyEmails(db, send)).toBe(0);

    const anonymous = await visitorWithConversation();
    await reply(anonymous.conversationId, "Hello?", 90);
    expect(await processReplyEmails(db, send)).toBe(0);
    expect(outbox).toHaveLength(0);
  });

  it("records a failed send and does not retry it into a loop", async () => {
    const visitor = await visitorWithConversation("ndapewa@example.test");
    await reply(visitor.conversationId, "Friday", 90);
    expect(await processReplyEmails(db, async () => { throw new Error("email_rejected_422"); })).toBe(0);
    expect(await processReplyEmails(db, send)).toBe(0);
    const audit = await db.execute(sql`select action, details from audit_events where action like 'reply_email%'`);
    expect(audit).toEqual([{ action: "reply_email_failed", details: { replies: 1, reason: "email_rejected_422" } }]);
  });
});

describe("the links in the email", () => {
  it("opens the same conversation in a browser that never had the session", async () => {
    const visitor = await visitorWithConversation("ndapewa@example.test");
    const token = signLink(SECRET, { purpose: "resume", conversationId: visitor.conversationId, contactId: visitor.contactId, expiresAt: Date.now() + 60_000 });
    const response = await resumeRoute(new Request(`${BASE}/chat/general/resume?t=${token}`), { params: Promise.resolve({ slug: "general" }) });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${BASE}/chat/general`);
    const cookie = cookieValue(response);
    expect(cookie).toMatch(/^communications_visitor=./);
    // A same-site portal's partitioned cookie would otherwise be sent first and name another session.
    expect(response.headers.getSetCookie()[0]).toMatch(/^communications_visitor=; .*Partitioned.*Max-Age=0$/);
    const conversation = await conversationRoute(new Request(`${BASE}/api/visitor/conversation?inbox=general`, { headers: { cookie } }));
    const data = (await conversation.json()).data;
    expect(data.id).toBe(visitor.conversationId);
    expect(data.messages.map((m: { body: string }) => m.body)).toEqual(["When does registration close?"]);
    expect(data.email).toEqual({ address: "ndapewa@example.test", updates: true, available: true });
  });

  it("refuses an altered, expired or misdirected link and lands on the plain chat", async () => {
    const visitor = await visitorWithConversation("ndapewa@example.test");
    const expired = signLink(SECRET, { purpose: "resume", conversationId: visitor.conversationId, contactId: visitor.contactId, expiresAt: Date.now() - 1 });
    const other = signLink(SECRET, { purpose: "resume", conversationId: visitor.conversationId, contactId: randomUUID(), expiresAt: Date.now() + 60_000 });
    for (const token of [expired, "garbage", other]) {
      const response = await resumeRoute(new Request(`${BASE}/chat/general/resume?t=${token}`), { params: Promise.resolve({ slug: "general" }) });
      expect(response.status).toBe(303);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    const response = await resumeRoute(new Request(`${BASE}/chat/general/resume?t=${expired}`), { params: Promise.resolve({ slug: "general" }) });
    expect(response.headers.get("location")).toBe(`${BASE}/chat/general?link=expired`);
  });

  it("stops reply emails from the one-click endpoint, and giving an address in the chat turns them back on", async () => {
    const visitor = await visitorWithConversation("ndapewa@example.test");
    const token = signLink(SECRET, { purpose: "unsubscribe", conversationId: visitor.conversationId, contactId: visitor.contactId, expiresAt: Date.now() + 60_000 });
    const stopped = await stopRoute(new Request(`${BASE}/chat/general/email-updates/stop?t=${token}`, { method: "POST" }), { params: Promise.resolve({ slug: "general" }) });
    expect(stopped.status).toBe(303);
    await reply(visitor.conversationId, "Friday", 90);
    expect(await processReplyEmails(db, send)).toBe(0);

    const resumeToken = signLink(SECRET, { purpose: "resume", conversationId: visitor.conversationId, contactId: visitor.contactId, expiresAt: Date.now() + 60_000 });
    const resumed = await resumeRoute(new Request(`${BASE}/chat/general/resume?t=${resumeToken}`), { params: Promise.resolve({ slug: "general" }) });
    const cookie = cookieValue(resumed);
    const conversation = await (await conversationRoute(new Request(`${BASE}/api/visitor/conversation?inbox=general`, { headers: { cookie } }))).json();
    const saved = await emailRoute(new Request(`${BASE}/api/visitor/email?inbox=general`, {
      method: "PUT",
      headers: { origin: BASE, "content-type": "application/json", cookie, "X-Communications-Visitor": conversation.data.sessionId },
      body: JSON.stringify({ email: "N.Shikongo@Example.test" }),
    }));
    expect(saved.status).toBe(200);
    expect((await saved.json()).data).toEqual({ address: "n.shikongo@example.test", updates: true, available: true });
    await reply(visitor.conversationId, "Bring your ID.", 70);
    expect(await processReplyEmails(db, send)).toBe(1);
    expect(outbox[0]!.message.to).toBe("n.shikongo@example.test");
  });
});
