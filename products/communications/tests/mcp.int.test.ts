import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_MAX_BODY_BYTES } from "@codefox/shared/mcp/server.ts";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants, inboxes } from "@/lib/db/schema";
import { getConversation, sendStaffMessage } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { POST as mcpRoute } from "@/app/api/mcp/route";
import { GET as conversationsRoute } from "@/app/api/conversations/route";
import { login } from "@/lib/auth/service";
import { deactivateTestUser, prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { gatewayToken } from "./helpers/gateway";

vi.mock("@/lib/mcp/suite-auth", async (importOriginal) => (await import("./helpers/gateway")).withTestGateway(await importOriginal()));

const BASE_URL = "https://communications.example.test";

async function callMcp(key: string, name: string, args: Record<string, unknown>) {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
    fetch: async (input, init) => {
      const source = input instanceof Request ? input : new Request(input, init);
      const headers = new Headers(source.headers);
      if (init?.headers) new Headers(init.headers).forEach((value, header) => headers.set(header, value));
      const request = new Request(`${BASE_URL}/api/mcp`, {
        method: source.method,
        headers,
        body: source.body,
        // Node's fetch implementation requires this for a streamed request body.
        duplex: source.body ? "half" : undefined,
      } as RequestInit & { duplex?: "half" });
      return mcpRoute(request);
    },
  });
  const client = new Client({ name: "communications-integration-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    return await client.callTool({ name, arguments: args });
  } finally {
    await client.close().catch(() => undefined);
  }
}

function structured<T>(result: Awaited<ReturnType<typeof callMcp>>): T {
  return result.structuredContent as T;
}

describe("the MCP transport", () => {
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

  async function memberFixture(): Promise<{ member: StaffUser; key: string; inboxId: string; visibleId: string; hiddenId: string; cookie: string }> {
    const member = await provisionUser(db, {
      email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member",
    });
    const grantedInboxId = randomUUID();
    const hiddenInboxId = randomUUID();
    await db.insert(inboxes).values([
      { id: grantedInboxId, name: "Support", slug: "support" },
      { id: hiddenInboxId, name: "Sales", slug: "sales" },
    ]);
    await db.insert(inboxGrants).values({ inboxId: grantedInboxId, userId: member.id });
    const visibleSession = await startVisitorSession(db, { inboxSlug: "support", name: "Visible visitor" });
    const hiddenSession = await startVisitorSession(db, { inboxSlug: "sales", name: "Hidden visitor" });
    const visible = await sendVisitorMessage(db, visibleSession.token, { body: "Visible question", requestId: randomUUID() });
    const hidden = await sendVisitorMessage(db, hiddenSession.token, { body: "Hidden question", requestId: randomUUID() });
    const key = gatewayToken(member.id);
    const session = await login(db, { email: member.email, password: "a-long-test-password" });
    return { member, key, inboxId: grantedInboxId, visibleId: visible.id!, hiddenId: hidden.id!, cookie: `communications_session=${session.token}` };
  }

  it("uses a real SDK client for initialize, initialized, ping, tools/list and tools/call", async () => {
    const f = await memberFixture();
    const workspace = await callMcp(f.key, "get_workspace", {});
    expect(workspace.isError).not.toBe(true);
    expect(structured<{ user: { id: string }; inboxes: Array<{ slug: string }> }>(workspace)).toMatchObject({
      user: { id: f.member.id }, inboxes: [{ slug: "support" }],
    });

    const listed = await callMcp(f.key, "list_conversations", {});
    expect(structured<{ items: Array<{ id: string }> }>(listed).items.map((item) => item.id)).toEqual([f.visibleId]);
    // The handledBy filter is the same optional input as over HTTP.
    expect(structured<{ items: unknown[] }>(await callMcp(f.key, "list_conversations", { handledBy: "people" })).items).toHaveLength(1);
    expect(structured<{ items: unknown[] }>(await callMcp(f.key, "list_conversations", { handledBy: "agent" })).items).toHaveLength(0);
    const detail = await callMcp(f.key, "get_conversation", { id: f.visibleId });
    expect(structured<{ id: string; messages: Array<{ body: string }> }>(detail)).toMatchObject({
      id: f.visibleId, messages: [{ body: "Visible question" }],
    });
    // Tags: written over the transport, then read back through the list's filter and list_tags, inside the grant only.
    expect(structured<{ tags: string[] }>(await callMcp(f.key, "add_conversation_tag", { id: f.visibleId, tag: "Refund" })).tags).toEqual(["refund"]);
    expect((await callMcp(f.key, "add_conversation_tag", { id: f.hiddenId, tag: "refund" })).isError).toBe(true);
    expect(structured<{ items: Array<{ id: string; tags: string[] }> }>(await callMcp(f.key, "list_conversations", { tag: "refund" })).items)
      .toEqual([expect.objectContaining({ id: f.visibleId, tags: ["refund"] })]);
    expect(structured<{ tags: unknown[] }>(await callMcp(f.key, "list_tags", { inboxId: f.inboxId }))).toEqual({ tags: [{ tag: "refund", conversations: 1 }] });
    const policy = await callMcp(f.key, "get_ai_policy", { id: f.inboxId });
    expect(structured<{ mode: string; autoStatus: string }>(policy)).toMatchObject({ inboxId: f.inboxId, mode: "off", autoStatus: "n/a", evaluation: null });
  });

  /**
   * The fifty-one core tools, pinned with the connectors turned off in the environment.
   *
   * Pinned as a list rather than a count, and with `COMMUNICATIONS_CONNECTORS` set to none, so it keeps saying the
   * thing it was written to say — nothing reaches `/api/mcp` that nobody added on purpose — now that a connector's
   * tools come and go with the environment. A connector's own tools are pinned in its own test; the assertion
   * below is what stops one appearing in the core set by accident.
   *
   * It was eleven, all of them reads, earlier. The seventeen added then are the product's own
   * writes and the three reads they needed (`lib/mcp/conversation-tools.ts`, `knowledge-tools.ts`,
   * `admin-tools.ts`), registered in that order; `tests/mcp-writes.int.test.ts` is where each one's behaviour and
   * annotations live. `set_staff_inbox_access` was the last of them: the one product write MCP could not reach
   * while the mapping it needed lived in an HTTP route. The three tag tools (`list_tags`, `add_conversation_tag`,
   * `remove_conversation_tag`) arrived. The thirteen after them came, when
   * every screen of the workspace was mapped to a tool (`lib/mcp/mcp-parity.json`): the bell, assignees, Fennec,
   * file downloads, the export as a file and the install's updates. Adding a person and erasing a visitor stay off
   * MCP on purpose (`lib/mcp/admin-tools.ts`).
   */
  it("exposes exactly fifty-one core tools with the connectors off, with schemas shared with HTTP inputs", async () => {
    process.env.COMMUNICATIONS_CONNECTORS = "none";
    const f = await memberFixture();
    const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/api/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${f.key}` } },
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init);
        return mcpRoute(new Request(`${BASE_URL}/api/mcp`, request));
      },
    });
    const client = new Client({ name: "communications-schema-test", version: "1.0.0" });
    try {
      await client.connect(transport);
      await client.ping();
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toEqual([
        "get_workspace", "get_overview", "list_conversations", "list_tags", "get_conversation",
        "list_knowledge", "get_knowledge_source", "get_knowledge_version", "search_knowledge",
        "get_ai_policy", "get_embed_settings", "list_ai_runs", "get_ai_run",
        "send_message", "update_conversation", "add_conversation_tag", "remove_conversation_tag", "return_conversation_to_agent",
        "request_ai_run", "dismiss_ai_run", "list_assignees", "get_fennec_person", "add_fennec_lead", "get_attachment", "download_attachment",
        "import_knowledge", "publish_knowledge", "withdraw_knowledge", "search_knowledge_passages", "get_knowledge_version_original",
        "download_knowledge_original",
        "set_ai_policy", "set_embed_settings", "list_inboxes", "create_inbox", "update_inbox", "get_people_overview",
        "list_staff", "set_staff_status", "set_staff_role",
        "set_staff_inbox_access", "get_export_summary", "export_data", "get_updates", "apply_update",
        // The operator's own bell, then the suite's Report a bug button, registered last: the one tool here that is
        // not a Culpeo capability of its own.
        "list_notifications", "mark_notifications_read", "clear_notifications", "get_notification_preferences", "set_notification_preferences",
        "report_bug",
      ]);
      expect(tools.tools.find((tool) => tool.name === "get_conversation")?.inputSchema).toMatchObject({
        type: "object", required: ["id"], additionalProperties: false,
      });
    } finally {
      await client.close();
      delete process.env.COMMUNICATIONS_CONNECTORS;
    }
  });

  it("registers a connector's tools only where that connector is enabled", async () => {
    const f = await memberFixture();
    const names = async () => {
      const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/api/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${f.key}` } },
        fetch: async (input, init) => {
          const request = input instanceof Request ? input : new Request(input, init);
          return mcpRoute(new Request(`${BASE_URL}/api/mcp`, request));
        },
      });
      const client = new Client({ name: "communications-connector-test", version: "1.0.0" });
      try {
        await client.connect(transport);
        return (await client.listTools()).tools.map((tool) => tool.name);
      } finally {
        await client.close();
      }
    };

    process.env.COMMUNICATIONS_CONNECTORS = "whatsapp";
    try {
      expect(await names()).toContain("get_whatsapp_connection");
      process.env.COMMUNICATIONS_CONNECTORS = "none";
      // Absent, not present-and-refusing. An agent reading the tool list is entitled to read it as what this
      // instance can do, and a tool that only ever answers "turned off in the environment" misleads it.
      expect(await names()).not.toContain("get_whatsapp_connection");
    } finally {
      delete process.env.COMMUNICATIONS_CONNECTORS;
    }
  });

  it("matches HTTP visibility and returns tool errors for inaccessible records", async () => {
    const f = await memberFixture();
    const http = await conversationsRoute(new Request(`${BASE_URL}/api/conversations`, {
      headers: { cookie: f.cookie },
    }));
    const httpIds = ((await http.json()) as { data: { items: Array<{ id: string }> } }).data.items.map((item) => item.id);
    const mcp = structured<{ items: Array<{ id: string }> }>(await callMcp(f.key, "list_conversations", {}));
    expect(mcp.items.map((item) => item.id)).toEqual(httpIds);

    const denied = await callMcp(f.key, "get_conversation", { id: f.hiddenId });
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied.content)).not.toContain("Hidden question");
  });

  it("matches scoped HTTP and MCP history search after later activity", async () => {
    const f = await memberFixture();
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    for (const id of [f.visibleId, f.hiddenId]) {
      let detail = await getConversation(db, admin, id);
      for (const kind of ["outgoing", "note", "note"] as const) {
        detail = await sendStaffMessage(db, admin, id, { body: `${kind}-archived-reference`, kind, requestId: randomUUID(), expectedVersion: detail.version });
      }
      await sendStaffMessage(db, admin, id, { body: "Later activity", kind: "outgoing", requestId: randomUUID(), expectedVersion: detail.version });
    }
    for (const search of ["outgoing-archived", "note-archived"]) {
      const http = await conversationsRoute(new Request(`${BASE_URL}/api/conversations?search=${search}`, { headers: { cookie: f.cookie } }));
      expect(http.status).toBe(200);
      const data = (await http.json()).data;
      expect(data.items.map((item: { id: string }) => item.id)).toEqual([f.visibleId]);
      const mcp = await callMcp(f.key, "list_conversations", { search });
      expect(mcp.isError).not.toBe(true);
      expect(structured(mcp)).toEqual(data);
    }
  });

  it("accepts the gateway's token only and rejects deactivated principals", async () => {
    const f = await memberFixture();
    // A product key of the old kind is no credential here any more, whatever its shape.
    await expect(callMcp(`cmk_${randomUUID()}.not-a-gateway-token`, "get_workspace", {})).rejects.toMatchObject({ code: 401 });

    await deactivateTestUser(db, f.member.id);
    await expect(callMcp(f.key, "get_workspace", {})).rejects.toMatchObject({ code: 401 });

    const cookieOnly = await mcpRoute(new Request(`${BASE_URL}/api/mcp`, {
      method: "POST",
      headers: { cookie: f.cookie, accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
    }));
    expect(cookieOnly.status).toBe(401);
    expect(cookieOnly.headers.get("www-authenticate")).toBe("Bearer");
  });

  /**
   * A gateway call writes, and is still only its person's authority: every tool calls the same access-controlled
   * service the browser calls, so a member reaches a member's writes and is refused an administrator's.
   */
  it("lets a member write through the gateway, and still refuses them an administrator's tool", async () => {
    const f = await memberFixture();

    const detail = structured<{ version: number }>(await callMcp(f.key, "get_conversation", { id: f.visibleId }));
    const sent = await callMcp(f.key, "send_message", {
      id: f.visibleId, body: "We are open weekdays.", kind: "outgoing",
      requestId: randomUUID(), expectedVersion: detail.version,
    });
    expect(sent.isError).not.toBe(true);
    expect(structured<{ messages: { body: string }[] }>(sent).messages.map((message) => message.body))
      .toContain("We are open weekdays.");

    const policy = await callMcp(f.key, "set_ai_policy", { id: f.inboxId, mode: "draft", expectedRevision: 0 });
    expect(policy.isError).toBe(true);
    expect(JSON.parse((policy.content as { text: string }[])[0]!.text).error.code).toBe("forbidden");
  });

  it("rejects oversized MCP JSON before SDK parsing", async () => {
    const f = await memberFixture();
    const response = await mcpRoute(new Request(`${BASE_URL}/api/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${f.key}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_conversations", arguments: { search: "x".repeat(MCP_MAX_BODY_BYTES) } } }),
    }));
    expect(response.status).toBe(413);
  });
});
