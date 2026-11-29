import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { login, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants, inboxes } from "@/lib/db/schema";
import { getConversation } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { POST as mcpRoute } from "@/app/api/mcp/route";
import { GET as knowledgeList, POST as knowledgeUpload } from "@/app/api/knowledge/route";
import { GET as knowledgeSource } from "@/app/api/knowledge/[id]/route";
import { GET as knowledgeVersion } from "@/app/api/knowledge/versions/[id]/route";
import { POST as knowledgePublish } from "@/app/api/knowledge/versions/[id]/publish/route";
import { POST as knowledgeWithdraw } from "@/app/api/knowledge/versions/[id]/withdraw/route";
import { GET as knowledgeSearch } from "@/app/api/knowledge/search/route";
import { GET as policyGet, PATCH as policyPatch } from "@/app/api/inboxes/[id]/ai-policy/route";
import { GET as runsGet, POST as runsPost } from "@/app/api/conversations/[id]/ai-runs/route";
import { GET as runGet } from "@/app/api/ai-runs/[id]/route";
import { gatewayToken } from "./helpers/gateway";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

vi.mock("@/lib/mcp/suite-auth", async (importOriginal) => (await import("./helpers/gateway")).withTestGateway(await importOriginal()));

const BASE_URL = "https://communications.example.test";
type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;

async function json(response: Response): Promise<Record<string, any>> { return response.json() as Promise<Record<string, any>>; }

describe("knowledge HTTP and MCP parity", () => {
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
  beforeEach(async () => {
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    await resetTestDatabase();
  });
  afterAll(async () => close?.());

  async function auth(user: StaffUser) {
    const session = await login(db, { email: user.email, password: "a-long-test-password" });
    return { cookie: `communications_session=${session.token}`, key: gatewayToken(user.id) };
  }
  function staffRequest(method: string, path: string, identity: { cookie: string }, actorId: string, body?: BodyInit, extra: Record<string, string> = {}) {
    return new Request(new URL(path, BASE_URL), { method, headers: { cookie: identity.cookie, "X-Communications-User": actorId, ...extra }, body });
  }
  async function route(handler: Handler, method: string, path: string, id: string, identity: { cookie: string }, actorId: string, body?: BodyInit, extra: Record<string, string> = {}) {
    return handler(staffRequest(method, path, identity, actorId, body, extra), { params: Promise.resolve({ id }) });
  }
  async function mcp(key: string, name: string, args: Record<string, unknown>) {
    const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/api/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
      fetch: async (input, init) => {
        const source = input instanceof Request ? input : new Request(input, init);
        return mcpRoute(new Request(`${BASE_URL}/api/mcp`, { method: source.method, headers: source.headers, body: source.body, duplex: source.body ? "half" : undefined } as RequestInit & { duplex?: "half" }));
      },
    });
    const client = new Client({ name: "knowledge-parity", version: "1" });
    try { await client.connect(transport); return await client.callTool({ name, arguments: args }); }
    finally { await client.close().catch(() => undefined); }
  }
  async function upload(identity: { cookie: string }, actor: StaffUser, inboxId: string, title: string, text: string, extra: Array<[string, string | Blob]> = [], audience: "external" | "internal" = "external") {
    const form = new FormData();
    form.append("inboxId", inboxId); form.append("title", title); form.append("audience", audience);
    form.append("file", new File([text], `${title}.txt`, { type: "text/plain" }));
    for (const [key, value] of extra) form.append(key, value);
    return knowledgeUpload(staffRequest("POST", "/api/knowledge", identity, actor.id, form, { origin: BASE_URL }));
  }

  it("keeps member/admin HTTP and real SDK results identical across source history", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const hiddenInboxId = randomUUID();
    await db.insert(inboxes).values({ id: hiddenInboxId, name: "Hidden", slug: "hidden" });
    await db.insert(inboxGrants).values({ inboxId: "00000000-0000-4000-8000-000000000001", userId: member.id });
    const adminAuth = await auth(admin); const memberAuth = await auth(member);
    const created = (await json(await upload(adminAuth, admin, "00000000-0000-4000-8000-000000000001", "Hours", "Opening hours are weekdays."))).data;
    const hidden = (await json(await upload(adminAuth, admin, hiddenInboxId, "Private", "Hidden material."))).data;
    const version = created.versions[0];
    const publishBody = JSON.stringify({ expectedRevision: created.revision, effectiveFrom: "2026-01-01T00:00:00.000Z", effectiveUntil: null, supersedesVersionId: null });
    await route(knowledgePublish, "POST", `/api/knowledge/versions/${version.id}/publish`, version.id, adminAuth, admin.id, publishBody, { origin: BASE_URL, "content-type": "application/json" });
    const second = new FormData();
    second.append("inboxId", created.inboxId); second.append("sourceId", created.id); second.append("expectedRevision", "2"); second.append("title", "Hours v2"); second.append("audience", "internal"); second.append("file", new File(["Staff history."], "hours.md", { type: "text/markdown" }));
    const updated = (await json(await knowledgeUpload(staffRequest("POST", "/api/knowledge", adminAuth, admin.id, second, { origin: BASE_URL })))).data;

    expect((await route(knowledgeSource, "GET", `/api/knowledge/${created.id}?id=${hidden.id}`, created.id, memberAuth, member.id)).status).toBe(400);
    expect((await route(knowledgeVersion, "GET", `/api/knowledge/versions/${version.id}?id=${updated.versions[0].id}`, version.id, memberAuth, member.id)).status).toBe(400);
    for (const [handler, path, id] of [
      [knowledgeSource, `/api/knowledge/${created.id}?surprise=true`, created.id],
      [knowledgeVersion, `/api/knowledge/versions/${version.id}?surprise=true`, version.id],
    ] as const) expect((await route(handler, "GET", path, id, memberAuth, member.id)).status).toBe(400);
    expect((await route(knowledgeSource, "GET", `/api/knowledge/${created.id}?beforeVersion=2`, created.id, memberAuth, member.id)).status).toBe(200);
    expect((await route(knowledgeVersion, "GET", `/api/knowledge/versions/${version.id}?offset=0`, version.id, memberAuth, member.id)).status).toBe(200);

    for (const [actorAuth, actor] of [[memberAuth, member], [adminAuth, admin]] as const) {
      for (const [path, tool, args, handler, id] of [
        ["/api/knowledge", "list_knowledge", {}, knowledgeList, ""],
        [`/api/knowledge/${created.id}`, "get_knowledge_source", { id: created.id }, knowledgeSource, created.id],
        [`/api/knowledge/versions/${updated.versions[0].id}`, "get_knowledge_version", { id: updated.versions[0].id }, knowledgeVersion, updated.versions[0].id],
        [`/api/knowledge/search?inboxId=${created.inboxId}&query=weekdays&audience=external`, "search_knowledge", { inboxId: created.inboxId, query: "weekdays", audience: "external" }, knowledgeSearch, ""],
      ] as const) {
        const http = await route(handler as Handler, "GET", path, id, actorAuth, actor.id);
        expect(http.status).toBe(200);
        expect((await mcp(actorAuth.key, tool, args)).structuredContent).toEqual((await json(http)).data);
      }
    }
    expect((await route(knowledgeSource, "GET", `/api/knowledge/${hidden.id}`, hidden.id, memberAuth, member.id)).status).toBe(404);
    const historical = await route(knowledgeVersion, "GET", `/api/knowledge/versions/${version.id}`, version.id, memberAuth, member.id);
    expect((await json(historical)).data.version).toMatchObject({ id: version.id, state: "published", audience: "external" });
  });

  it("publishes, searches and withdraws with strict schemas and guarded admin mutations", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const inboxId = "00000000-0000-4000-8000-000000000001";
    await db.insert(inboxGrants).values({ inboxId, userId: member.id });
    const adminAuth = await auth(admin); const memberAuth = await auth(member);
    const created = (await json(await upload(adminAuth, admin, inboxId, "Guide", "Approved fox answer."))).data;
    const versionId = created.versions[0].id;
    expect((await route(knowledgeList, "GET", "/api/knowledge?surprise=true", "", memberAuth, member.id)).status).toBe(400);
    expect((await route(knowledgeSource, "GET", "/api/knowledge/not-a-uuid", "not-a-uuid", memberAuth, member.id)).status).toBe(400);
    const denied = await route(knowledgePublish, "POST", `/api/knowledge/versions/${versionId}/publish`, versionId, memberAuth, member.id,
      JSON.stringify({ expectedRevision: 1, effectiveFrom: new Date().toISOString(), effectiveUntil: null, supersedesVersionId: null }), { origin: BASE_URL, "content-type": "application/json" });
    expect(denied.status).toBe(403);
    const invalid = await route(knowledgePublish, "POST", `/api/knowledge/versions/${versionId}/publish`, versionId, adminAuth, admin.id,
      JSON.stringify({ expectedRevision: 1, effectiveFrom: new Date().toISOString(), effectiveUntil: null, supersedesVersionId: null, extra: true }), { origin: BASE_URL, "content-type": "application/json" });
    expect((await json(invalid)).error.code).toBe("invalid_request");
    const published = await route(knowledgePublish, "POST", `/api/knowledge/versions/${versionId}/publish`, versionId, adminAuth, admin.id,
      JSON.stringify({ expectedRevision: 1, effectiveFrom: "2026-01-01T00:00:00.000Z", effectiveUntil: null, supersedesVersionId: null }), { origin: BASE_URL, "content-type": "application/json" });
    expect((await json(published)).data.versions[0].state).toBe("published");
    const search = await route(knowledgeSearch, "GET", `/api/knowledge/search?inboxId=${inboxId}&query=fox&audience=external`, "", memberAuth, member.id);
    expect((await json(search)).data.evidence).toHaveLength(1);

    const internal = (await json(await upload(adminAuth, admin, inboxId, "Internal", "confidential staff token.", [], "internal"))).data;
    await route(knowledgePublish, "POST", `/api/knowledge/versions/${internal.versions[0].id}/publish`, internal.versions[0].id, adminAuth, admin.id,
      JSON.stringify({ expectedRevision: 1, effectiveFrom: "2026-01-01T00:00:00.000Z", effectiveUntil: null, supersedesVersionId: null }), { origin: BASE_URL, "content-type": "application/json" });
    expect((await json(await route(knowledgeSearch, "GET", `/api/knowledge/search?inboxId=${inboxId}&query=confidential&audience=external`, "", memberAuth, member.id))).data.evidence).toEqual([]);
    expect((await json(await route(knowledgeSearch, "GET", `/api/knowledge/search?inboxId=${inboxId}&query=confidential&audience=internal`, "", memberAuth, member.id))).data.evidence).toHaveLength(1);

    const future = (await json(await upload(adminAuth, admin, inboxId, "Future", "future-only token."))).data;
    await route(knowledgePublish, "POST", `/api/knowledge/versions/${future.versions[0].id}/publish`, future.versions[0].id, adminAuth, admin.id,
      JSON.stringify({ expectedRevision: 1, effectiveFrom: "2099-01-01T00:00:00.000Z", effectiveUntil: null, supersedesVersionId: null }), { origin: BASE_URL, "content-type": "application/json" });
    expect((await json(await route(knowledgeSearch, "GET", `/api/knowledge/search?inboxId=${inboxId}&query=future&audience=external`, "", memberAuth, member.id))).data.evidence).toEqual([]);

    const expired = (await json(await upload(adminAuth, admin, inboxId, "Expired", "expired-only token."))).data;
    await route(knowledgePublish, "POST", `/api/knowledge/versions/${expired.versions[0].id}/publish`, expired.versions[0].id, adminAuth, admin.id,
      JSON.stringify({ expectedRevision: 1, effectiveFrom: "2020-01-01T00:00:00.000Z", effectiveUntil: "2021-01-01T00:00:00.000Z", supersedesVersionId: null }), { origin: BASE_URL, "content-type": "application/json" });
    expect((await json(await route(knowledgeSearch, "GET", `/api/knowledge/search?inboxId=${inboxId}&query=expired&audience=external`, "", memberAuth, member.id))).data.evidence).toEqual([]);

    const withdrawn = await route(knowledgeWithdraw, "POST", `/api/knowledge/versions/${versionId}/withdraw`, versionId, adminAuth, admin.id,
      JSON.stringify({ expectedRevision: 2 }), { origin: BASE_URL, "content-type": "application/json" });
    expect((await json(withdrawn)).data.versions[0].state).toBe("withdrawn");
    const empty = await route(knowledgeSearch, "GET", `/api/knowledge/search?inboxId=${inboxId}&query=fox&audience=external`, "", memberAuth, member.id);
    expect((await json(empty)).data.evidence).toEqual([]);
  });

  it("keeps assistance policy and run HTTP reads identical to native SDK tools", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const inboxId = "00000000-0000-4000-8000-000000000001";
    await db.insert(inboxGrants).values({ inboxId, userId: member.id });
    const adminAuth = await auth(admin); const memberAuth = await auth(member);
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.fixture.test";
    process.env.CODEFOX_AUTH_FEED_SECRET = "f".repeat(40);
    await route(policyPatch, "PATCH", `/api/inboxes/${inboxId}/ai-policy`, inboxId, adminAuth, admin.id,
      JSON.stringify({ mode: "draft", expectedRevision: 0 }), { origin: BASE_URL, "content-type": "application/json" });
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const sent = await sendVisitorMessage(db, visitor.token, { body: "Help", requestId: randomUUID() });
    const conversation = await getConversation(db, member, sent.id!);
    const created = await route(runsPost, "POST", `/api/conversations/${conversation.id}/ai-runs`, conversation.id, memberAuth, member.id,
      JSON.stringify({ kind: "summary", requestId: randomUUID(), expectedVersion: conversation.version }), { origin: BASE_URL, "content-type": "application/json" });
    const runId = (await json(created)).data.id;
    for (const [path, tool, args, handler, id] of [
      [`/api/inboxes/${inboxId}/ai-policy`, "get_ai_policy", { id: inboxId }, policyGet, inboxId],
      [`/api/conversations/${conversation.id}/ai-runs`, "list_ai_runs", { id: conversation.id }, runsGet, conversation.id],
      [`/api/ai-runs/${runId}`, "get_ai_run", { id: runId }, runGet, runId],
    ] as const) {
      const http = await route(handler as Handler, "GET", path, id, memberAuth, member.id);
      expect(http.status).toBe(200);
      expect((await mcp(memberAuth.key, tool, args)).structuredContent).toEqual((await json(http)).data);
    }
  });

  it("bounds multipart while reading and rejects malformed, duplicate and oversized uploads", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const inboxId = "00000000-0000-4000-8000-000000000001";
    await db.insert(inboxGrants).values({ inboxId, userId: member.id });
    const adminAuth = await auth(admin); const memberAuth = await auth(member);
    expect((await upload(adminAuth, admin, inboxId, "Duplicate", "body", [["title", "again"]])).status).toBe(400);
    expect((await upload(adminAuth, admin, inboxId, "Extra", "body", [["surprise", "x"]])).status).toBe(400);
    expect((await upload(adminAuth, admin, inboxId, "Large", "x".repeat(5 * 1024 * 1024 + 1))).status).toBe(400);
    const malformed = await knowledgeUpload(staffRequest("POST", "/api/knowledge", adminAuth, admin.id, "not multipart", { origin: BASE_URL, "content-type": "text/plain" }));
    expect(malformed.status).toBe(415);
    const invalidMultipart = await knowledgeUpload(staffRequest("POST", "/api/knowledge", adminAuth, admin.id, "SECRET RAW PARSER INPUT", { origin: BASE_URL, "content-type": "multipart/form-data; boundary=missing" }));
    expect(invalidMultipart.status).toBe(400);
    expect(await invalidMultipart.text()).not.toContain("SECRET RAW PARSER INPUT");

    const oversized = new Uint8Array(6 * 1024 * 1024 + 1);
    const streamed = new Request(`${BASE_URL}/api/knowledge`, { method: "POST", headers: { cookie: adminAuth.cookie, "X-Communications-User": admin.id, origin: BASE_URL, "content-type": "multipart/form-data; boundary=x" }, body: new ReadableStream({ start(controller) { controller.enqueue(oversized); controller.close(); } }), duplex: "half" } as RequestInit & { duplex: "half" });
    const tooLarge = await knowledgeUpload(streamed);
    expect(tooLarge.status).toBe(413);
    expect((await json(tooLarge)).error.code).toBe("request_too_large");

    const unread = new Request(`${BASE_URL}/api/knowledge`, { method: "POST", headers: { cookie: memberAuth.cookie, "X-Communications-User": member.id, origin: BASE_URL, "content-type": "multipart/form-data; boundary=x" }, body: new Uint8Array([1]) });
    expect((await knowledgeUpload(unread)).status).toBe(403);
    expect(unread.bodyUsed).toBe(false);
    const gatewayOnly = new Request(`${BASE_URL}/api/knowledge`, { method: "POST", headers: { authorization: `Bearer ${adminAuth.key}`, "X-Communications-User": admin.id, origin: BASE_URL, "content-type": "multipart/form-data; boundary=x" }, body: new Uint8Array([1]) });
    expect((await knowledgeUpload(gatewayOnly)).status).toBe(401);
    expect(gatewayOnly.bodyUsed).toBe(false);
  });
});
