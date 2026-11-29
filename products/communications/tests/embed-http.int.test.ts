import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "@/lib/db/client";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { GET as probeGet, POST as probePost } from "@/app/api/visitor/probe/route";
import { POST as sessionRoute } from "@/app/api/visitor/session/route";
import { POST as restartRoute } from "@/app/api/visitor/session/restart/route";
import { GET as conversationRoute } from "@/app/api/visitor/conversation/route";
import { GET as unreadRoute } from "@/app/api/visitor/unread/route";
import { POST as seenRoute } from "@/app/api/visitor/seen/route";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { setEmbedSettings } from "@/lib/embed/settings";
import { provisionUser } from "@/lib/auth/service";
import { policyCache } from "@/lib/embed/csp";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

const BASE = "https://chat.example.test";
let db: Database;
let close: () => Promise<void>;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = BASE;
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => { await close(); });
beforeEach(async () => { await resetTestDatabase(); });

function json(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, { method: "POST", headers: { origin: BASE, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
}
// The cookie a response leaves live: the last Set-Cookie (a visitor-cookie set is preceded by an expiry).
function cookieOf(response: Response): string {
  return response.headers.getSetCookie().at(-1) ?? "";
}

describe("the probe", () => {
  it("sets a five-minute partitioned cookie and reports whether it came back", async () => {
    const set = await probePost();
    expect(set.status).toBe(200);
    const cookie = cookieOf(set);
    expect(cookie).toMatch(/^communications_probe=1; HttpOnly; Path=\/; SameSite=None; Secure; Partitioned; Expires=/);
    const absent = await probeGet(new Request(`${BASE}/api/visitor/probe`));
    expect((await absent.json()).data).toEqual({ cookies: false });
    const present = await probeGet(new Request(`${BASE}/api/visitor/probe`, { headers: { cookie: "communications_probe=1" } }));
    expect((await present.json()).data).toEqual({ cookies: true });
  });
});

describe("session carriers", () => {
  it("keeps Lax cookies and no token in the body for the hosted page", async () => {
    const response = await sessionRoute(json("/api/visitor/session", { inboxSlug: "general", name: "Jordan" }));
    expect(response.status).toBe(201);
    expect(cookieOf(response)).toMatch(/SameSite=Lax/);
    expect(cookieOf(response)).not.toMatch(/Partitioned/);
    expect((await response.json()).data).not.toHaveProperty("token");
  });
  it("sets a partitioned cookie for an embedded request and returns the token only when asked", async () => {
    const cookieMode = await sessionRoute(json("/api/visitor/session", { inboxSlug: "general", name: "Jordan" }, { "X-Communications-Embedded": "1" }));
    expect(cookieOf(cookieMode)).toMatch(/SameSite=None; Secure; Partitioned/);
    expect((await cookieMode.json()).data).not.toHaveProperty("token");
    const tokenMode = await sessionRoute(json("/api/visitor/session", { inboxSlug: "general", name: "Jordan", carrier: "token" }, { "X-Communications-Embedded": "1" }));
    const body = (await tokenMode.json()).data as { token: string; sessionId: string; expiresAt: string };
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(cookieOf(tokenMode)).toMatch(/Partitioned/);
    // The bearer header is a full carrier: no cookie needed.
    const bearer = await conversationRoute(new Request(`${BASE}/api/visitor/conversation?inbox=general`, { headers: { authorization: `Bearer ${body.token}`, "X-Communications-Visitor": body.sessionId } }));
    expect(bearer.status).toBe(200);
    expect((await bearer.json()).data.sessionId).toBe(body.sessionId);
    const wrong = await conversationRoute(new Request(`${BASE}/api/visitor/conversation?inbox=general`, { headers: { authorization: "Bearer not-a-real-token-at-all-0000000000" } }));
    expect(wrong.status).toBe(401);
  });
  it("honours the instance session cap", async () => {
    process.env.COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES = "2";
    try {
      for (let i = 0; i < 2; i++) expect((await sessionRoute(json("/api/visitor/session", { inboxSlug: "general", name: `V${i}` }))).status).toBe(201);
      expect((await sessionRoute(json("/api/visitor/session", { inboxSlug: "general", name: "V3" }))).status).toBe(429);
    } finally {
      delete process.env.COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES;
    }
  });
});

// A page on a sibling subdomain is same-site, so the browser sends the frames' partitioned cookie and the hosted
// page's Lax cookie together and the server reads the older. Every visitor-cookie set expires the other variant first
// (first, because a browser that ignores Partitioned treats the two as one cookie), so only one can name a session.
describe("one visitor cookie at a time", () => {
  const embedded = { "X-Communications-Embedded": "1" };
  const lax = /^communications_visitor=[^;]+; HttpOnly; Path=\/; SameSite=Lax; Expires=/;
  const partitioned = /^communications_visitor=[^;]+; HttpOnly; Path=\/; SameSite=None; Secure; Partitioned; Expires=/;
  const expiresLax = /^communications_visitor=; HttpOnly; Path=\/; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; Max-Age=0$/;
  const expiresPartitioned = /^communications_visitor=; HttpOnly; Path=\/; SameSite=None; Secure; Partitioned; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0$/;
  const sets = (response: Response) => response.headers.getSetCookie();

  it("a new session from a frame expires the Lax cookie before setting the partitioned one, and the hosted page the reverse", async () => {
    const framed = await sessionRoute(json("/api/visitor/session", { inboxSlug: "general", name: "Jordan" }, embedded));
    expect(framed.status).toBe(201);
    expect(sets(framed)).toHaveLength(2);
    expect(sets(framed)[0]).toMatch(expiresLax);
    expect(sets(framed)[1]).toMatch(partitioned);
    const hosted = await sessionRoute(json("/api/visitor/session", { inboxSlug: "general", name: "Jordan" }));
    expect(hosted.status).toBe(201);
    expect(sets(hosted)).toHaveLength(2);
    expect(sets(hosted)[0]).toMatch(expiresPartitioned);
    expect(sets(hosted)[1]).toMatch(lax);
  });

  it("a reused session rewrites the same pair", async () => {
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Jordan" });
    const framed = await sessionRoute(json("/api/visitor/session", { inboxSlug: "general", name: "Jordan" }, { ...embedded, cookie: `communications_visitor=${session.token}` }));
    expect((await framed.json()).data).toMatchObject({ sessionId: session.sessionId, reused: true });
    expect(sets(framed)[0]).toMatch(expiresLax);
    expect(sets(framed)[1]).toMatch(partitioned);
    const hosted = await sessionRoute(json("/api/visitor/session", { inboxSlug: "general", name: "Jordan" }, { cookie: `communications_visitor=${session.token}` }));
    expect((await hosted.json()).data).toMatchObject({ sessionId: session.sessionId, reused: true });
    expect(sets(hosted)[0]).toMatch(expiresPartitioned);
    expect(sets(hosted)[1]).toMatch(lax);
  });

  it("a restart from a frame holding both cookies (the older, hosted one read first) expires the Lax one before setting the new session", async () => {
    const hostedSession = await startVisitorSession(db, { inboxSlug: "general", name: "Jordan" });
    // The browser sends both; the older (the hosted page's) comes first and is the one the server reads.
    const framed = await restartRoute(json("/api/visitor/session/restart?inbox=general", {}, {
      ...embedded,
      cookie: `communications_visitor=${hostedSession.token}; communications_visitor=stale-partitioned-value-000000000000`,
      "X-Communications-Visitor": hostedSession.sessionId,
    }));
    expect(framed.status).toBe(201);
    const body = (await framed.json()).data as { sessionId: string };
    expect(body.sessionId).not.toBe(hostedSession.sessionId);
    expect(sets(framed)).toHaveLength(2);
    expect(sets(framed)[0]).toMatch(expiresLax);
    expect(sets(framed)[1]).toMatch(partitioned);
    const hosted = await restartRoute(json("/api/visitor/session/restart?inbox=general", {}, {
      cookie: `communications_visitor=${hostedSession.token}`,
      "X-Communications-Visitor": hostedSession.sessionId,
    }));
    expect(hosted.status).toBe(201);
    expect(sets(hosted)[0]).toMatch(expiresPartitioned);
    expect(sets(hosted)[1]).toMatch(lax);
  });
});

describe("session restart", () => {
  const bearer = (token: string, sessionId: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, "X-Communications-Visitor": sessionId, ...extra });
  const restart = (token: string, sessionId: string, extra: Record<string, string> = {}) =>
    restartRoute(json("/api/visitor/session/restart?inbox=general", {}, bearer(token, sessionId, extra)));
  const conversation = (token: string, sessionId: string) =>
    conversationRoute(new Request(`${BASE}/api/visitor/conversation?inbox=general`, { headers: bearer(token, sessionId) }));
  const cookieValue = (response: Response) => decodeURIComponent(cookieOf(response).split(";")[0]!.split("=").slice(1).join("="));
  const sessionCount = async () => Number((await db.execute(sql`select count(*)::int as n from visitor_sessions`))[0]!.n);

  it("mints a new session for the same contact with no conversation, and leaves the old one untouched", async () => {
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Jordan" });
    const before = await sendVisitorMessage(db, session.token, { body: "Hello?", requestId: randomUUID() });
    const response = await restart(session.token, session.sessionId, { "X-Communications-Embedded": "1" });
    expect(response.status).toBe(201);
    expect(cookieOf(response)).toMatch(/SameSite=None; Secure; Partitioned/);
    const body = (await response.json()).data as { sessionId: string; expiresAt: string; token: string };
    expect(body.sessionId).not.toBe(session.sessionId);
    // Bearer mode gets the new token in the body; the expiresAt is a fresh thirty days.
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);
    // The cookie carries the NEW token: it authenticates the new session, not the old.
    expect(cookieValue(response)).toBe(body.token);
    expect(cookieValue(response)).not.toBe(session.token);
    // Same inbox, contact and channel identity as the old session; no conversation yet.
    const rows = await db.execute(sql`
      select vs.id, vs.inbox_id, vs.channel_identity_id, vs.conversation_id, ci.contact_id
      from visitor_sessions vs join channel_identities ci on ci.id = vs.channel_identity_id
      where vs.id in (${session.sessionId}, ${body.sessionId})
    `);
    const oldRow = rows.find((row) => (row as { id: string }).id === session.sessionId) as { inbox_id: string; channel_identity_id: string; conversation_id: string | null; contact_id: string };
    const newRow = rows.find((row) => (row as { id: string }).id === body.sessionId) as typeof oldRow;
    expect(newRow.inbox_id).toBe(oldRow.inbox_id);
    expect(newRow.channel_identity_id).toBe(oldRow.channel_identity_id);
    expect(newRow.contact_id).toBe(oldRow.contact_id);
    expect(newRow.conversation_id).toBeNull();
    const fresh = await conversation(body.token, body.sessionId);
    expect(fresh.status).toBe(200);
    expect((await fresh.json()).data).toMatchObject({ sessionId: body.sessionId, id: null, messages: [] });
    // The next message on the new session opens a new conversation; the old one is unchanged.
    const after = await sendVisitorMessage(db, body.token, { body: "Starting over", requestId: randomUUID() });
    expect(after.id).not.toBe(before.id);
    const oldConversation = await db.execute(sql`select status, preview from conversations where id = ${before.id}`);
    expect(oldConversation[0]).toMatchObject({ status: "open", preview: "Hello?" });
    // The old session was not revoked: it still authenticates and still reads its own thread.
    const old = await conversation(session.token, session.sessionId);
    expect(old.status).toBe(200);
    const oldData = (await old.json()).data;
    expect(oldData.sessionId).toBe(session.sessionId);
    expect(oldData.id).toBe(before.id);
    expect(oldData.messages.map((message: { body: string }) => message.body)).toContain("Hello?");
  });

  it("sets a Lax cookie and returns no token when the cookie carried the session", async () => {
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Jordan" });
    const response = await restartRoute(json("/api/visitor/session/restart?inbox=general", {}, { cookie: `communications_visitor=${session.token}`, "X-Communications-Visitor": session.sessionId }));
    expect(response.status).toBe(201);
    expect(cookieOf(response)).toMatch(/SameSite=Lax/);
    expect(cookieOf(response)).not.toMatch(/Partitioned/);
    expect((await response.json()).data).not.toHaveProperty("token");
  });

  it("needs a credential and enforces the session-id guard", async () => {
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Jordan" });
    const anonymous = await restartRoute(json("/api/visitor/session/restart?inbox=general", {}));
    expect(anonymous.status).toBe(401);
    const wrong = await restart(session.token, randomUUID());
    expect(wrong.status).toBe(409);
    const missing = await restartRoute(json("/api/visitor/session/restart?inbox=general", {}, { authorization: `Bearer ${session.token}` }));
    expect(missing.status).toBe(409);
  });

  it("counts against the global new-session limit", async () => {
    process.env.COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES = "1";
    try {
      const session = await startVisitorSession(db, { inboxSlug: "general", name: "Jordan" });
      const first = await restart(session.token, session.sessionId);
      expect(first.status).toBe(201);
      const body = (await first.json()).data as { sessionId: string; token: string };
      const before = await sessionCount();
      expect((await restart(body.token, body.sessionId)).status).toBe(429);
      expect(await sessionCount()).toBe(before);
    } finally {
      delete process.env.COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES;
    }
  });

  it("refuses another inbox, a missing or foreign origin, and an expired session, minting nothing", async () => {
    await db.execute(sql`insert into inboxes (id, name, slug) values (${randomUUID()}, 'Other', 'other')`);
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Jordan" });
    const headers = bearer(session.token, session.sessionId);
    const other = await restartRoute(json("/api/visitor/session/restart?inbox=other", {}, headers));
    expect(other.status).toBe(409);
    const noOrigin = await restartRoute(new Request(`${BASE}/api/visitor/session/restart?inbox=general`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" }));
    expect(noOrigin.status).toBe(403);
    const foreign = await restartRoute(json("/api/visitor/session/restart?inbox=general", {}, { ...headers, origin: "https://evil.example" }));
    expect(foreign.status).toBe(403);
    await db.execute(sql`update visitor_sessions set expires_at = now() - interval '1 second'`);
    expect((await restart(session.token, session.sessionId)).status).toBe(401);
    expect(await sessionCount()).toBe(1);
  });

  it("lets a cookie win over a bearer for another session, and returns no token", async () => {
    const a = await startVisitorSession(db, { inboxSlug: "general", name: "Alex" });
    const b = await startVisitorSession(db, { inboxSlug: "general", name: "Blair" });
    const response = await restartRoute(json("/api/visitor/session/restart?inbox=general", {}, { cookie: `communications_visitor=${b.token}`, authorization: `Bearer ${a.token}`, "X-Communications-Visitor": b.sessionId }));
    expect(response.status).toBe(201);
    const body = (await response.json()).data as { sessionId: string };
    expect(body).not.toHaveProperty("token");
    const identity = async (id: string) => ((await db.execute(sql`select channel_identity_id from visitor_sessions where id = ${id}`))[0] as { channel_identity_id: string }).channel_identity_id;
    expect(await identity(body.sessionId)).toBe(await identity(b.sessionId));
  });

  it("treats an empty cookie as no credential and falls through to the bearer", async () => {
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Jordan" });
    const response = await conversationRoute(new Request(`${BASE}/api/visitor/conversation?inbox=general`, { headers: { cookie: "communications_visitor=", authorization: `Bearer ${session.token}` } }));
    expect(response.status).toBe(200);
    expect((await response.json()).data.sessionId).toBe(session.sessionId);
  });
});

describe("unread and seen", () => {
  async function visitorWithReply(name = "Jordan") {
    const session = await startVisitorSession(db, { inboxSlug: "general", name });
    const conversation = await sendVisitorMessage(db, session.token, { body: "Hello?", requestId: randomUUID() });
    const replies: string[] = [];
    for (const [index, body] of ["First reply", "Second reply"].entries()) {
      const id = randomUUID();
      await db.execute(sql`insert into messages (id, conversation_id, kind, body, author_name, agent_authored, request_id, created_at)
        values (${id}, ${conversation.id}, 'outgoing', ${body}, 'Agent', true, ${randomUUID()}::uuid, now() - make_interval(secs => ${2 - index}))`);
      replies.push(id);
    }
    return { session, conversationId: conversation.id!, replies, own: conversation.messages[0]!.id };
  }
  const headers = (token: string, sessionId: string) => ({ authorization: `Bearer ${token}`, "X-Communications-Visitor": sessionId, origin: BASE });
  const unread = async (token: string, sessionId: string) => (await (await unreadRoute(new Request(`${BASE}/api/visitor/unread?inbox=general`, { headers: headers(token, sessionId) }))).json()).data;
  const seen = (token: string, sessionId: string, body: unknown) => seenRoute(json("/api/visitor/seen?inbox=general", body, headers(token, sessionId)));

  it("counts public replies after the last seen point and never notes or the visitor's own messages", async () => {
    const { session, replies } = await visitorWithReply();
    expect(await unread(session.token, session.sessionId)).toEqual({ count: 2, status: "open" });
    const response = await seen(session.token, session.sessionId, { upTo: replies[1] });
    expect(response.status).toBe(200);
    expect((await response.json()).data.seenAt).toMatch(/^\d{4}-/);
    expect(await unread(session.token, session.sessionId)).toEqual({ count: 0, status: "open" });
  });

  it("keeps a reply that landed after the page the visitor saw unread, and never moves the watermark backwards", async () => {
    const { session, replies } = await visitorWithReply();
    expect((await seen(session.token, session.sessionId, { upTo: replies[0] })).status).toBe(200);
    expect(await unread(session.token, session.sessionId)).toEqual({ count: 1, status: "open" });
    expect((await seen(session.token, session.sessionId, { upTo: replies[1] })).status).toBe(200);
    expect(await unread(session.token, session.sessionId)).toEqual({ count: 0, status: "open" });
    expect((await seen(session.token, session.sessionId, { upTo: replies[0] })).status).toBe(200);
    expect(await unread(session.token, session.sessionId)).toEqual({ count: 0, status: "open" });
  });

  it("refuses a message from another conversation, the visitor's own message, and a body without upTo", async () => {
    const { session, own } = await visitorWithReply();
    const other = await visitorWithReply("Casey");
    expect((await seen(session.token, session.sessionId, { upTo: other.replies[1] })).status).toBe(404);
    expect((await seen(session.token, session.sessionId, { upTo: own })).status).toBe(404);
    expect((await seen(session.token, session.sessionId, {})).status).toBe(400);
    expect(await unread(session.token, session.sessionId)).toEqual({ count: 2, status: "open" });
  });

  it("answers a conversation read with no credential as no conversation yet, and still refuses a stale one", async () => {
    // The hosted page and the opened widget read this before a visitor has started: `null`, not a 401, so a first
    // visit logs no error and the intro form shows.
    const anonymous = await conversationRoute(new Request(`${BASE}/api/visitor/conversation?inbox=general`));
    expect(anonymous.status).toBe(200);
    expect((await anonymous.json()).data).toBeNull();
    const stale = await conversationRoute(new Request(`${BASE}/api/visitor/conversation?inbox=general`, { headers: { Authorization: `Bearer ${"A".repeat(43)}` } }));
    expect(stale.status).toBe(401);
    expect((await stale.json()).error.code).toBe("visitor_session_required");
  });
});

describe("frame-ancestors", () => {
  it("reflects the inbox's origins for the frames and none for the hosted page", async () => {
    policyCache.clear();
    const admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Admin", role: "admin" });
    await setEmbedSettings(db, admin, { inboxId: "00000000-0000-4000-8000-000000000001", expectedRevision: 0, allowedOrigins: ["https://www.example.com"] });
    const frame = await proxy(new NextRequest(`${BASE}/embed/general`));
    expect(frame.headers.get("content-security-policy")).toBe("frame-ancestors 'self' https://www.example.com");
    const status = await proxy(new NextRequest(`${BASE}/embed/general/status`));
    expect(status.headers.get("content-security-policy")).toBe("frame-ancestors 'self' https://www.example.com");
    const chat = await proxy(new NextRequest(`${BASE}/chat/general`));
    expect(chat.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    await setEmbedSettings(db, admin, { inboxId: "00000000-0000-4000-8000-000000000001", expectedRevision: 1, allowedOrigins: [] });
    const afterSave = await proxy(new NextRequest(`${BASE}/embed/general`));
    expect(afterSave.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    policyCache.clear();
    const unknown = await proxy(new NextRequest(`${BASE}/embed/missing`));
    expect(unknown.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
  });
});
