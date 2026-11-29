import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { login as loginService, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants, inboxes } from "@/lib/db/schema";
import { getVisitorAttachment, getVisitorConversation, sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";
import { GET as workspaceRoute } from "@/app/api/workspace/route";
import { GET as conversationsRoute } from "@/app/api/conversations/route";
import { GET as conversationGetRoute, PATCH as conversationPatchRoute } from "@/app/api/conversations/[id]/route";
import { POST as staffMessagesRoute } from "@/app/api/conversations/[id]/messages/route";
import { POST as returnToAgentRoute } from "@/app/api/conversations/[id]/return-to-agent/route";
import { POST as visitorSessionRoute } from "@/app/api/visitor/session/route";
import { GET as visitorConversationRoute } from "@/app/api/visitor/conversation/route";
import { POST as visitorMessagesRoute } from "@/app/api/visitor/messages/route";
import { deactivateTestUser, prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

const staffActors = new Map<string, string>();
const BASE_URL = "https://communications.example.test";
type RouteHandler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;

const routes: Record<string, RouteHandler> = {
  "POST /api/auth/login": loginRoute,
  "POST /api/auth/logout": logoutRoute,
  "GET /api/workspace": workspaceRoute,
  "GET /api/conversations": conversationsRoute,
  "GET /api/conversations/:id": conversationGetRoute,
  "PATCH /api/conversations/:id": conversationPatchRoute,
  "POST /api/conversations/:id/messages": staffMessagesRoute,
  "POST /api/conversations/:id/return-to-agent": returnToAgentRoute,
  "POST /api/visitor/session": visitorSessionRoute,
  "GET /api/visitor/conversation": visitorConversationRoute,
  "POST /api/visitor/messages": visitorMessagesRoute,
};

async function callRoute(method: string, path: string, options: {
  cookie?: string;
  origin?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  omitIdentity?: boolean;
} = {}): Promise<Response> {
  const url = new URL(path, BASE_URL);
  const conversationMatch = url.pathname.match(/^\/api\/conversations\/([^/]+)(\/messages|\/return-to-agent)?$/);
  const routePath = conversationMatch
    ? `/api/conversations/:id${conversationMatch[2] ?? ""}`
    : url.pathname;
  const handler = routes[`${method} ${routePath}`] as RouteHandler | undefined;
  if (!handler) throw new Error(`No test route for ${method} ${path}`);
  const headers = new Headers(options.headers);
  if (options.cookie) headers.set("cookie", options.cookie);
  const actor = options.cookie ? staffActors.get(options.cookie) : undefined;
  if (actor && !options.omitIdentity && !headers.has("X-Communications-User")) headers.set("X-Communications-User", actor);
  if (options.origin) headers.set("origin", options.origin);
  let body: string | undefined;
  if (options.rawBody !== undefined) body = options.rawBody;
  if (options.body !== undefined) body = JSON.stringify(options.body);
  if (body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
  const request = new Request(url, { method, headers, body });
  return handler(request, { params: Promise.resolve({ id: conversationMatch?.[1] ?? "" }) });
}

async function json(response: Response): Promise<Record<string, any>> {
  return response.json() as Promise<Record<string, any>>;
}

function cookieValue(response: Response, name: string): string {
  const cookie = response.headers.get("set-cookie") ?? "";
  const value = cookie.match(new RegExp(`(?:^|, )${name}=([^;]+)`))?.[1];
  if (!value) throw new Error(`Missing ${name} cookie: ${cookie}`);
  return `${name}=${value}`;
}

describe("authenticated HTTP API", () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = BASE_URL;
    process.env.ORG_NAME = "Test team";
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => resetTestDatabase());
  afterAll(async () => close?.());

  async function staffCookie(user?: StaffUser): Promise<string> {
    const account = user ?? await provisionUser(db, {
      email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin",
    });
    const session = await loginService(db, { email: account.email, password: "a-long-test-password" });
    const cookie = `communications_session=${session.token}`;
    staffActors.set(cookie, account.id);
    return cookie;
  }

  it("sets hardened staff and visitor cookies, reuses matching visitor sessions, and revokes logout", async () => {
    const user = await provisionUser(db, {
      email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin",
    });
    const login = await callRoute("POST", "/api/auth/login", {
      origin: BASE_URL, body: { email: user.email, password: "a-long-test-password" },
    });
    expect(login.status).toBe(200);
    expect(login.headers.get("set-cookie")).toMatch(/^communications_session=.*HttpOnly.*Path=\/.*SameSite=Lax.*Secure/i);
    const cookie = cookieValue(login, "communications_session");
    staffActors.set(cookie, user.id);
    expect((await json(await callRoute("GET", "/api/workspace", { cookie }))).data.user.id).toBe(user.id);

    const visitor = await callRoute("POST", "/api/visitor/session", {
      origin: BASE_URL, body: { inboxSlug: "general", name: "Visitor", email: "visitor@example.test" },
    });
    expect(visitor.status).toBe(201);
    expect(visitor.headers.get("set-cookie")).toMatch(/^communications_visitor=.*HttpOnly.*Path=\/.*SameSite=Lax.*Secure/i);
    const visitorCookie = cookieValue(visitor, "communications_visitor");
    const reused = await callRoute("POST", "/api/visitor/session", {
      cookie: visitorCookie, origin: BASE_URL, body: { inboxSlug: "general", name: "Ignored" },
    });
    expect(reused.status).toBe(200);
    expect((await json(reused)).data.reused).toBe(true);
    expect((await db.execute(sql`select count(*)::int as count from visitor_sessions`))[0]?.count).toBe(1);

    const logout = await callRoute("POST", "/api/auth/logout", { cookie, origin: BASE_URL, body: {} });
    expect(logout.status).toBe(200);
    expect(logout.headers.get("set-cookie")).toContain("communications_session=;");
    expect((await callRoute("GET", "/api/workspace", { cookie })).status).toBe(401);
  });

  it("lands the rail's form sign-out on /login?signed_out=1, never a bare /login that would start a sign-in", async () => {
    const out = await callRoute("POST", "/api/auth/logout", {
      origin: BASE_URL,
      rawBody: "",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(out.status).toBe(303);
    const location = new URL(out.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("signed_out")).toBe("1");
  });

  it("returns generic login denial, rejects cross-origin mutations and requires staff authentication", async () => {
    const denied = await callRoute("POST", "/api/auth/login", {
      origin: BASE_URL, body: { email: "missing@example.test", password: "wrong-password-value" },
    });
    expect(denied.status).toBe(401);
    expect(await json(denied)).toEqual({ error: { code: "auth.invalid_credentials", message: "Email or password is incorrect." } });
    expect((await callRoute("GET", "/api/workspace")).status).toBe(401);
    expect((await callRoute("GET", "/api/conversations")).status).toBe(401);

    const cookie = await staffCookie();
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const thread = await sendVisitorMessage(db, session.token, { body: "Question", requestId: randomUUID() });
    const read = await callRoute("GET", `/api/conversations/${thread.id}`, { cookie });
    const detail = (await json(read)).data;
    const rejected = await callRoute("PATCH", `/api/conversations/${thread.id}`, {
      cookie, origin: "https://unrelated.example", body: { expectedVersion: detail.version, status: "resolved" },
    });
    expect(rejected.status).toBe(403);
    expect((await json(rejected)).error.code).toBe("request.invalid_origin");
  });

  it.each(["%", "%E0%A4%A"])("treats malformed staff cookie %s as unauthenticated", async (value) => {
    const response = await callRoute("GET", "/api/workspace", {
      cookie: `communications_session=${value}`,
    });
    expect(response.status).toBe(401);
    expect(await json(response)).toEqual({
      error: { code: "auth.unauthenticated", message: "Authentication is required." },
    });
  });

  it("treats malformed visitor cookies as absent without exposing or writing conversation data", async () => {
    const read = await callRoute("GET", "/api/visitor/conversation?inbox=general", {
      cookie: "communications_visitor=%",
    });
    // Absent reads as "no conversation yet" (the intro form), with nothing of any conversation in it.
    expect(read.status).toBe(200);
    expect((await json(read)).data).toBeNull();

    const write = await callRoute("POST", "/api/visitor/messages?inbox=general", {
      cookie: "communications_visitor=%E0%A4%A",
      origin: BASE_URL,
      body: { body: "Must not be written", requestId: randomUUID() },
    });
    expect(write.status).toBe(401);
    expect((await json(write)).error.code).toBe("visitor_session_required");
    expect((await db.execute(sql`select count(*)::int as count from messages`))[0]?.count).toBe(0);
  });

  it("strictly validates JSON inputs and rejects bodies over 64 KiB", async () => {
    const cookie = await staffCookie();
    const unknown = await callRoute("POST", "/api/auth/logout", { cookie, origin: BASE_URL, body: { surprise: true } });
    expect(unknown.status).toBe(400);
    expect((await json(unknown)).error.code).toBe("invalid_request");
    const malformed = await callRoute("POST", "/api/auth/login", { origin: BASE_URL, rawBody: "{" });
    expect(malformed.status).toBe(400);
    expect((await json(malformed)).error.code).toBe("invalid_json");
    const oversized = await callRoute("POST", "/api/auth/login", {
      origin: BASE_URL,
      rawBody: JSON.stringify({ email: "a@example.test", password: "x".repeat(65 * 1024) }),
    });
    expect(oversized.status).toBe(413);
    expect((await json(oversized)).error.code).toBe("request_too_large");
  });

  it("accepts a visitor message carrying a real image attachment above the 64 KiB JSON default", async () => {
    const session = await callRoute("POST", "/api/visitor/session", {
      origin: BASE_URL,
      body: { inboxSlug: "general", name: "Visitor" },
    });
    const cookie = cookieValue(session, "communications_visitor");
    const sessionId = (await json(session)).data.sessionId;
    // 100 KiB PNG (valid magic, zero-padded) → ~133 KiB of base64, well over the
    // 64 KiB default that used to 413 any real pasted image before validation.
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(100 * 1024),
    ]);
    const accepted = await callRoute("POST", "/api/visitor/messages?inbox=general", {
      cookie,
      headers: { "X-Communications-Visitor": sessionId },
      origin: BASE_URL,
      body: {
        body: "Here is a screenshot",
        requestId: randomUUID(),
        attachments: [{ contentType: "image/png", contentBase64: png.toString("base64") }],
      },
    });
    expect(accepted.status).toBe(201);
  });

  it("stores staff images on a reply and a note, shows both to staff and only the reply's to the visitor", async () => {
    const cookie = await staffCookie();
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const started = await sendVisitorMessage(db, visitor.token, { body: "Where is my parcel?", requestId: randomUUID() });
    // Over the 64 KiB JSON default, as a real screenshot is.
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100 * 1024)]);
    const image = { contentType: "image/png", contentBase64: png.toString("base64") };
    let version = (await json(await callRoute("GET", `/api/conversations/${started.id}`, { cookie }))).data.version;
    const send = async (kind: "outgoing" | "note", body: string, attachments: unknown[]) => {
      const response = await callRoute("POST", `/api/conversations/${started.id}/messages`, {
        cookie, origin: BASE_URL, body: { expectedVersion: version, body, kind, requestId: randomUUID(), attachments },
      });
      const answer = await json(response);
      if (response.status === 201) version = answer.data.version;
      return { response, data: answer.data, error: answer.error };
    };

    const reply = await send("outgoing", "Here is the tracking page", [image]);
    expect(reply.response.status).toBe(201);
    const note = await send("note", "Courier's own screenshot", [image]);
    expect(note.response.status).toBe(201);
    const [replyMessage, noteMessage] = note.data.messages.slice(-2);
    expect(replyMessage).toMatchObject({ kind: "outgoing", attachments: [{ contentType: "image/png" }] });
    expect(noteMessage).toMatchObject({ kind: "note", attachments: [{ contentType: "image/png" }] });

    const seen = await getVisitorConversation(db, visitor.token);
    const visible = seen.messages.find((message) => message.body === "Here is the tracking page");
    expect(visible?.attachments).toEqual([{ id: replyMessage.attachments[0].id, contentType: "image/png" }]);
    expect(seen.messages.some((message) => message.body === "Courier's own screenshot")).toBe(false);
    await expect(getVisitorAttachment(db, visitor.token, replyMessage.attachments[0].id)).resolves.toMatchObject({ contentType: "image/png" });
    // The note's file is as private as the note: a 404, even holding its id.
    await expect(getVisitorAttachment(db, visitor.token, noteMessage.attachments[0].id)).rejects.toMatchObject({ status: 404 });

    // The visitor's checks hold for staff too: not an image, and more than three.
    const renamed = await send("outgoing", "A text file", [{ contentType: "image/png", contentBase64: Buffer.from("not an image").toString("base64") }]);
    expect(renamed.response.status).toBe(400);
    expect(renamed.error.code).toBe("attachment_invalid");
    const tooMany = await send("outgoing", "Four images", [image, image, image, image]);
    expect(tooMany.response.status).toBe(400);
  });

  it("converts domain errors and exposes workspace, list, detail, update, and staff message routes", async () => {
    const cookie = await staffCookie();
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const started = await sendVisitorMessage(db, visitor.token, { body: "Need help", requestId: randomUUID() });
    const workspace = await callRoute("GET", "/api/workspace", { cookie });
    expect(workspace.headers.get("cache-control")).toBe("no-store");
    expect((await json(workspace)).data.organisationName).toBe("Test team");
    expect((await json(await callRoute("GET", "/api/conversations?status=open", { cookie }))).data.items).toHaveLength(1);
    const detail = (await json(await callRoute("GET", `/api/conversations/${started.id}`, { cookie }))).data;
    const changed = await callRoute("PATCH", `/api/conversations/${started.id}`, {
      cookie, origin: BASE_URL, body: { expectedVersion: detail.version, status: "waiting" },
    });
    const changedBody = await json(changed);
    expect(changedBody.data.status).toBe("waiting");
    const sent = await callRoute("POST", `/api/conversations/${started.id}/messages`, {
      cookie, origin: BASE_URL,
      body: { expectedVersion: changedBody.data.version, body: "Internal context", kind: "note", requestId: randomUUID() },
    });
    expect((await json(sent)).data.messages.at(-1)).toMatchObject({ body: "Internal context", kind: "note" });
    const stale = await callRoute("PATCH", `/api/conversations/${started.id}`, {
      cookie, origin: BASE_URL, body: { expectedVersion: detail.version, status: "resolved" },
    });
    expect(stale.status).toBe(409);
    expect((await json(stale)).error.code).toBe("conversation_changed");
  });

  it("binds visitor reads and writes to the requested inbox without revealing or changing either thread", async () => {
    const secondInboxId = randomUUID();
    await db.insert(inboxes).values({ id: secondInboxId, name: "Sales", slug: "sales" });
    const general = await startVisitorSession(db, { inboxSlug: "general", name: "General visitor" });
    const sales = await startVisitorSession(db, { inboxSlug: "sales", name: "Sales visitor" });
    await sendVisitorMessage(db, general.token, { body: "General secret", requestId: randomUUID() });
    await sendVisitorMessage(db, sales.token, { body: "Sales secret", requestId: randomUUID() });
    const generalCookie = `communications_visitor=${general.token}`;

    const wrongRead = await callRoute("GET", "/api/visitor/conversation?inbox=sales", { cookie: generalCookie });
    expect(wrongRead.status).toBe(409);
    expect((await json(wrongRead)).error.code).toBe("visitor_session_changed");
    const wrongWrite = await callRoute("POST", "/api/visitor/messages?inbox=sales", {
      cookie: generalCookie, origin: BASE_URL, body: { body: "Must not cross", requestId: randomUUID() },
    });
    expect(wrongWrite.status).toBe(409);
    expect((await json(wrongWrite)).error.code).toBe("visitor_session_changed");
    const bodies = await db.execute(sql`select body from messages order by body`);
    expect(bodies.map((row) => row.body)).toEqual(["General secret", "Sales secret"]);
    const rightRead = await callRoute("GET", "/api/visitor/conversation?inbox=general", { cookie: generalCookie });
    expect((await json(rightRead)).data.messages.map((message: { body: string }) => message.body)).toEqual(["General secret"]);
  });

  it("enforces durable visitor-session and per-actor message limits", async () => {
    await db.execute(sql`
      insert into request_limits (key, window_started_at, request_count)
      values ('visitor-session:global', now(), 100)
    `);
    const limitedSession = await callRoute("POST", "/api/visitor/session", {
      origin: BASE_URL, body: { inboxSlug: "general", name: "Visitor" },
    });
    expect(limitedSession.status).toBe(429);

    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const visitorCookie = `communications_visitor=${visitor.token}`;
    const digest = await db.execute(sql`select token_digest from visitor_sessions where token_digest is not null limit 1`);
    await db.execute(sql`
      insert into request_limits (key, window_started_at, request_count)
      values (${`visitor-message:${digest[0]!.token_digest}`}, now(), 30)
      on conflict (key) do update set request_count = 30, window_started_at = now()
    `);
    const limitedMessage = await callRoute("POST", "/api/visitor/messages?inbox=general", {
      cookie: visitorCookie, headers: { "X-Communications-Visitor": visitor.sessionId }, origin: BASE_URL, body: { body: "One too many", requestId: randomUUID() },
    });
    expect(limitedMessage.status).toBe(429);
    expect((await db.execute(sql`select count(*)::int as count from messages`))[0]?.count).toBe(0);

    const admin = await provisionUser(db, {
      email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin",
    });
    const staffCookieValue = await staffCookie(admin);
    const threadSession = await startVisitorSession(db, { inboxSlug: "general", name: "Another visitor" });
    const thread = await sendVisitorMessage(db, threadSession.token, { body: "Question", requestId: randomUUID() });
    const staffThread = (await json(await callRoute("GET", `/api/conversations/${thread.id}`, { cookie: staffCookieValue }))).data;
    await db.execute(sql`
      insert into request_limits (key, window_started_at, request_count)
      values (${`staff-message:${admin.id}`}, now(), 30)
    `);
    const staffLimited = await callRoute("POST", `/api/conversations/${thread.id}/messages`, {
      cookie: staffCookieValue,
      origin: BASE_URL,
      body: { body: "Answer", kind: "outgoing", requestId: randomUUID(), expectedVersion: staffThread.version },
    });
    expect(staffLimited.status).toBe(429);
    expect((await db.execute(sql`select count(*)::int as count from messages`))[0]?.count).toBe(1);
  });

  it("keeps a member's list and detail visibility scoped to granted inboxes", async () => {
    const member = await provisionUser(db, {
      email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member",
    });
    const secondInboxId = randomUUID();
    await db.insert(inboxes).values({ id: secondInboxId, name: "Sales", slug: "sales" });
    await db.insert(inboxGrants).values({ inboxId: secondInboxId, userId: member.id });
    const general = await startVisitorSession(db, { inboxSlug: "general", name: "General visitor" });
    const sales = await startVisitorSession(db, { inboxSlug: "sales", name: "Sales visitor" });
    const hidden = await sendVisitorMessage(db, general.token, { body: "General", requestId: randomUUID() });
    const visible = await sendVisitorMessage(db, sales.token, { body: "Sales", requestId: randomUUID() });
    const cookie = await staffCookie(member);
    expect((await json(await callRoute("GET", "/api/conversations", { cookie }))).data.items.map((item: { id: string }) => item.id)).toEqual([visible.id]);
    expect((await callRoute("GET", `/api/conversations/${hidden.id}`, { cookie })).status).toBe(404);
    await deactivateTestUser(db, member.id);
    expect((await callRoute("GET", "/api/conversations", { cookie })).status).toBe(401);
  });

  it("filters the list by handledBy in the query, across a page boundary", async () => {
    const cookie = await staffCookie();
    const contactId = randomUUID();
    await db.execute(sql`insert into contacts (id, name, email, email_verified) values (${contactId}, 'Visitor', null, false)`);
    // One older people-held conversation behind 60 newer agent-held ones: a client-side filter over the first page would miss it.
    const people = randomUUID();
    await db.execute(sql`insert into conversations (id, inbox_id, contact_id, subject, preview, handled_by, updated_at)
      values (${people}, '00000000-0000-4000-8000-000000000001', ${contactId}, 'Oldest', 'Oldest', 'people', now() - interval '61 minutes')`);
    for (let i = 0; i < 60; i += 1) {
      await db.execute(sql`insert into conversations (id, inbox_id, contact_id, subject, preview, handled_by, updated_at)
        values (${randomUUID()}, '00000000-0000-4000-8000-000000000001', ${contactId}, ${`Agent ${i}`}, 'Agent', 'agent', now() - (${i} * interval '1 minute'))`);
    }
    const filtered = await json(await callRoute("GET", "/api/conversations?handledBy=people", { cookie }));
    expect(filtered.data.items.map((item: { id: string }) => item.id)).toEqual([people]);
    expect(filtered.data.nextCursor).toBeNull();
    const agents = await json(await callRoute("GET", "/api/conversations?handledBy=agent", { cookie }));
    expect(agents.data.items).toHaveLength(50);
    expect(agents.data.items.every((item: { handledBy: string }) => item.handledBy === "agent")).toBe(true);
    const rest = await json(await callRoute("GET", `/api/conversations?handledBy=agent&cursor=${encodeURIComponent(agents.data.nextCursor)}`, { cookie }));
    expect(rest.data.items).toHaveLength(10);
    expect((await callRoute("GET", "/api/conversations?handledBy=robot", { cookie })).status).toBe(400);
  });

  it("rejects missing or replaced staff caller identity for writes, reads and logout", async () => {
    const first = await provisionUser(db, { email: "first@example.test", name: "First", password: "a-long-test-password", role: "admin" });
    const second = await provisionUser(db, { email: "second@example.test", name: "Second", password: "a-long-test-password", role: "admin" });
    const cookie = await staffCookie(second);
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const thread = await sendVisitorMessage(db, visitor.token, { body: "Question", requestId: randomUUID() });
    const detail = (await json(await callRoute("GET", `/api/conversations/${thread.id}`, { cookie }))).data;
    const headers = { "X-Communications-User": first.id };
    for (const change of [{ status: "resolved" }, { assigneeId: second.id }]) {
      const response = await callRoute("PATCH", `/api/conversations/${thread.id}`, { cookie, headers, origin: BASE_URL, body: { expectedVersion: detail.version, ...change } });
      expect(response.status).toBe(409); expect((await json(response)).error.code).toBe("staff_session_changed");
    }
    for (const kind of ["outgoing", "note"]) {
      const response = await callRoute("POST", `/api/conversations/${thread.id}/messages`, { cookie, headers, origin: BASE_URL, body: { expectedVersion: detail.version, kind, body: "Wrong author", requestId: randomUUID() } });
      expect(response.status).toBe(409);
    }
    expect((await callRoute("POST", "/api/auth/logout", { cookie, headers, origin: BASE_URL, body: {} })).status).toBe(409);
    expect((await callRoute("GET", "/api/workspace", { cookie })).status).toBe(200);
    expect((await callRoute("GET", `/api/conversations/${thread.id}`, { cookie, headers })).status).toBe(409);
    const missing = await callRoute("PATCH", `/api/conversations/${thread.id}`, { cookie, omitIdentity: true, origin: BASE_URL, body: { expectedVersion: detail.version, status: "resolved" } });
    expect(missing.status).toBe(409);
    const unchanged = (await json(await callRoute("GET", `/api/conversations/${thread.id}`, { cookie }))).data;
    expect(unchanged.version).toBe(detail.version); expect(unchanged.messages).toHaveLength(1);
  });

  it("exposes nonsecret visitor identity and rejects replacement within the same inbox", async () => {
    const first = await callRoute("POST", "/api/visitor/session", { origin: BASE_URL, body: { inboxSlug: "general", name: "First" } });
    const firstId = (await json(first)).data.sessionId;
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/);
    const firstCookie = cookieValue(first, "communications_visitor");
    const reused = await callRoute("POST", "/api/visitor/session", { cookie: firstCookie, origin: BASE_URL, body: { inboxSlug: "general", name: "Ignored" } });
    expect((await json(reused)).data.sessionId).toBe(firstId);
    const replacement = await callRoute("POST", "/api/visitor/session", { origin: BASE_URL, body: { inboxSlug: "general", name: "Second" } });
    const cookie = cookieValue(replacement, "communications_visitor");
    const replacementId = (await json(replacement)).data.sessionId;
    expect(replacementId).not.toBe(firstId);
    const discovery = (await json(await callRoute("GET", "/api/visitor/conversation?inbox=general", { cookie }))).data;
    expect(discovery.sessionId).toBe(replacementId);
    const headers = { "X-Communications-Visitor": firstId };
    expect((await callRoute("GET", "/api/visitor/conversation?inbox=general", { cookie, headers })).status).toBe(409);
    const body = { body: "Must stay in the original draft", requestId: randomUUID() };
    for (const expected of [firstId, ""]) {
      const response = await callRoute("POST", "/api/visitor/messages?inbox=general", { cookie, headers: { "X-Communications-Visitor": expected }, origin: BASE_URL, body });
      expect(response.status).toBe(409); expect((await json(response)).error.code).toBe("visitor_session_changed");
    }
    expect((await callRoute("POST", "/api/visitor/messages?inbox=general", { headers: { "X-Communications-Visitor": replacementId }, origin: BASE_URL, body })).status).toBe(401);
    expect((await db.execute(sql`select count(*)::int as count from messages`))[0]?.count).toBe(0);
    const accepted = await callRoute("POST", "/api/visitor/messages?inbox=general", { cookie, headers: { "X-Communications-Visitor": replacementId }, origin: BASE_URL, body });
    expect(accepted.status).toBe(201); expect((await json(accepted)).data.sessionId).toBe(replacementId);
  });

  it("guards return-to-agent by origin, inbox access and auto mode", async () => {
    const admin = await provisionUser(db, { email: "operator@example.test", name: "Operator", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const adminCookie = await staffCookie(admin);
    const memberCookie = await staffCookie(member);
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const thread = await sendVisitorMessage(db, visitor.token, { body: "Question", requestId: randomUUID() });
    const detail = (await json(await callRoute("GET", `/api/conversations/${thread.id}`, { cookie: adminCookie }))).data;
    expect(detail.handledBy).toBe("people");
    const body = { expectedVersion: detail.version };

    const noOrigin = await callRoute("POST", `/api/conversations/${thread.id}/return-to-agent`, { cookie: adminCookie, body });
    expect(noOrigin.status).toBe(403);
    expect((await json(noOrigin)).error.code).toBe("request.invalid_origin");

    const ungranted = await callRoute("POST", `/api/conversations/${thread.id}/return-to-agent`, { cookie: memberCookie, origin: BASE_URL, body });
    expect(ungranted.status).toBe(404);
    expect((await json(ungranted)).error.code).toBe("resource_not_found");

    await db.execute(sql`insert into ai_policies (inbox_id, mode, revision) values ('00000000-0000-4000-8000-000000000001', 'draft', 1)`);
    const notAuto = await callRoute("POST", `/api/conversations/${thread.id}/return-to-agent`, { cookie: adminCookie, origin: BASE_URL, body });
    expect(notAuto.status).toBe(409);
    expect((await json(notAuto)).error.code).toBe("auto_not_enabled");
    expect((await json(await callRoute("GET", `/api/conversations/${thread.id}`, { cookie: adminCookie }))).data.handledBy).toBe("people");
  });

});
