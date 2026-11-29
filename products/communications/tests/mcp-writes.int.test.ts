import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { ToolRegistrar } from "@/lib/mcp/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants } from "@/lib/db/schema";
import { getConversation } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { getEmbedSettings } from "@/lib/embed/settings";
import { registerAdminTools } from "@/lib/mcp/admin-tools";
import { registerConversationTools } from "@/lib/mcp/conversation-tools";
import { registerKnowledgeTools } from "@/lib/mcp/knowledge-tools";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { gatewayActor } from "./helpers/gateway";

/**
 * The product's own write tools over MCP.
 *
 * The transport, the read key and the connector gating are `tests/mcp.int.test.ts`'s; this file is about the three
 * modules themselves — which tools exist, whether their annotations tell a client the truth, that no input field
 * is credential-shaped, and that every write is the same access-controlled service the browser route calls. The
 * last one is what the three assertions per write are for: a member who was not granted the inbox is refused, the
 * rightful operator is allowed, and a concurrency argument that has gone stale is refused rather than clobbering.
 */

const INBOX = "00000000-0000-4000-8000-000000000001";
const PASSWORD = "a-long-test-password";

let db: Database;
let close: () => Promise<void>;
let admin: StaffUser;
let member: StaffUser;
let outsider: StaffUser;

type Tool = {
  annotations: Record<string, boolean>;
  schema: { parse(value: unknown): unknown; shape?: Record<string, unknown> };
  call(args: Record<string, unknown>): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] }>;
};

/** The tools as the modules register them, with the SDK's own parsing in front of each handler. */
function tools(actor: StaffUser): Map<string, Tool> {
  const found = new Map<string, Tool>();
  const server = {
    registerTool: (name: string, config: { annotations: Record<string, boolean>; inputSchema: Tool["schema"] }, handler: (args: unknown) => Promise<unknown>) => {
      found.set(name, {
        annotations: config.annotations,
        schema: config.inputSchema,
        call: async (args) => (await handler(config.inputSchema.parse(args))) as Awaited<ReturnType<Tool["call"]>>,
      });
      return undefined;
    },
  } as unknown as ToolRegistrar;
  registerConversationTools(server, db, actor);
  registerKnowledgeTools(server, db, actor);
  registerAdminTools(server, db, actor);
  return found;
}

const call = (actor: StaffUser, name: string, args: Record<string, unknown> = {}) => tools(actor).get(name)!.call(args);
const errorOf = (result: Awaited<ReturnType<Tool["call"]>>) => JSON.parse(result.content[0]!.text).error as { code: string; message: string };
const codeOf = async (actor: StaffUser, name: string, args: Record<string, unknown> = {}) => {
  const result = await call(actor, name, args);
  expect(result.isError, `${name} was expected to be refused`).toBe(true);
  return errorOf(result).code;
};
const okOf = async <T>(actor: StaffUser, name: string, args: Record<string, unknown> = {}): Promise<T> => {
  const result = await call(actor, name, args);
  expect(result.isError, `${name} failed: ${result.content[0]?.text}`).not.toBe(true);
  return result.structuredContent as T;
};

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = "https://communications.example.test";
  process.env.ORG_NAME = "Example team";
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => close?.());
beforeEach(async () => {
  await resetTestDatabase();
  delete process.env.CODEFOX_AUTH_FEED_SECRET;
  admin = await provisionUser(db, { email: "admin@example.test", name: "Ana Ruiz", password: PASSWORD, role: "admin" });
  member = await provisionUser(db, { email: "member@example.test", name: "Ben Member", password: PASSWORD, role: "member" });
  outsider = await provisionUser(db, { email: "outsider@example.test", name: "Cal Outsider", password: PASSWORD, role: "member" });
  await db.insert(inboxGrants).values({ inboxId: INBOX, userId: member.id });
});

/** A visitor conversation in the one inbox the member is granted, with its current version. */
async function conversation(): Promise<{ id: string; version: number }> {
  const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
  const sent = await sendVisitorMessage(db, visitor.token, { body: "What are your opening hours?", requestId: randomUUID() });
  const detail = await getConversation(db, admin, sent.id!);
  return { id: detail.id, version: detail.version };
}

/** A draft knowledge version, imported through the tool the way a caller would. */
async function draft(title = "Hours"): Promise<{ sourceId: string; versionId: string; revision: number }> {
  const source = await okOf<{ id: string; revision: number; versions: { id: string }[] }>(admin, "import_knowledge", {
    inboxId: INBOX, title, audience: "external", filename: "hours.txt", mediaType: "text/plain",
    content: Buffer.from("Opening hours are weekdays, nine to five.").toString("base64"),
  });
  return { sourceId: source.id, versionId: source.versions[0]!.id, revision: source.revision };
}

describe("an agent identity granted the inbox", () => {
  it("replies and notes under its own name, and never holds the conversation, so a person still can", async () => {
    const agentId = randomUUID();
    await db.execute(sql`
      insert into users (id, email, name, role, kind, status)
      values (${agentId}::uuid, 'your-agent@agents.example.test', 'Your agent', 'member', 'agent', 'active')
    `);
    await db.insert(inboxGrants).values({ inboxId: INBOX, userId: agentId });
    const agent = (await gatewayActor(db, agentId))!;
    const thread = await conversation();

    const replied = await okOf<{ version: number }>(agent, "send_message", {
      id: thread.id, body: "Replacements ship today.", kind: "outgoing", requestId: randomUUID(), expectedVersion: thread.version,
    });
    const noted = await okOf<{ version: number }>(agent, "send_message", {
      id: thread.id, body: "Follow up: credit the standing time.", kind: "note", requestId: randomUUID(), expectedVersion: replied.version,
    });
    const written = await db.execute(sql`select kind, author_name, author_user_id from messages where conversation_id = ${thread.id}::uuid and author_user_id = ${agentId}::uuid order by created_at`);
    expect(written).toEqual([
      { kind: "outgoing", author_name: "Your agent", author_user_id: agentId },
      { kind: "note", author_name: "Your agent", author_user_id: agentId },
    ]);
    const [held] = await db.execute(sql`select assignee_id from conversations where id = ${thread.id}::uuid`);
    expect(held!.assignee_id).toBeNull();

    // Nobody can hand it to the agent either, and a person answers after it without taking it over first.
    expect(await codeOf(admin, "update_conversation", { id: thread.id, expectedVersion: noted.version, assigneeId: agentId })).toBe("invalid_assignee");
    await okOf(member, "send_message", {
      id: thread.id, body: "Ben here, I have this now.", kind: "outgoing", requestId: randomUUID(), expectedVersion: noted.version,
    });
    const [taken] = await db.execute(sql`select assignee_id from conversations where id = ${thread.id}::uuid`);
    expect(taken!.assignee_id).toBe(member.id);
  });
});

describe("the write tools an agent is offered", () => {
  it("are these, and no tool takes a credential of any kind", () => {
    const registered = tools(admin);
    expect([...registered.keys()]).toEqual([
      "send_message", "update_conversation", "add_conversation_tag", "remove_conversation_tag", "return_conversation_to_agent",
      "request_ai_run", "dismiss_ai_run", "list_assignees", "get_fennec_person", "add_fennec_lead", "get_attachment", "download_attachment",
      "import_knowledge", "publish_knowledge", "withdraw_knowledge", "search_knowledge_passages", "get_knowledge_version_original",
      "download_knowledge_original",
      "set_ai_policy", "set_embed_settings", "list_inboxes", "create_inbox", "update_inbox", "get_people_overview",
        "list_staff", "set_staff_status", "set_staff_role",
      "set_staff_inbox_access", "get_export_summary", "export_data", "get_updates", "apply_update",
    ]);
    // The attack this names: a credential handed to a tool travels through the calling agent's transcript and
    // every log between it and here. No field of any tool accepts one — which is why there is no tool for
    // provisioning a colleague (it takes a password) or for minting or revoking a read key.
    for (const [name, tool] of registered) {
      for (const field of Object.keys(tool.schema.shape ?? {})) {
        expect(field, `${name}.${field}`).not.toMatch(/token|secret|webhook|password|credential|apikey/i);
      }
    }
  });

  /**
   * The annotations, as one table. A client shows these to a person before it confirms a call, so each one is a
   * claim about this instance: `destructive` only where nothing brings the thing back, `openWorld` only where the
   * call reaches past this instance — a visitor, a staff Slack channel, a customer's phone, a model.
   */
  it("annotate themselves truthfully", () => {
    const expected: Record<string, [boolean, boolean, boolean, boolean]> = {
      // readOnly, destructive, idempotent, openWorld
      "send_message": [false, false, true, true],
      "update_conversation": [false, false, true, true],
      // No version and no reach past this instance: a label is put on or taken off, and repeating either is a no-op.
      "add_conversation_tag": [false, false, true, false],
      "remove_conversation_tag": [false, false, true, false],
      "return_conversation_to_agent": [false, false, true, true],
      "request_ai_run": [false, false, true, true],
      "dismiss_ai_run": [false, true, true, false],
      "list_assignees": [true, false, true, false],
      // Both ask Fennec, so both reach past this instance; the lead is answered the same to a repeat.
      "get_fennec_person": [true, false, true, true],
      "add_fennec_lead": [false, false, true, true],
      "get_attachment": [true, false, true, false],
      "download_attachment": [true, false, true, false],
      "import_knowledge": [false, false, false, false],
      "publish_knowledge": [false, false, true, false],
      "withdraw_knowledge": [false, true, true, false],
      // A read of what retrieval matches on, so an operator can see why something was or was not found.
      "search_knowledge_passages": [true, false, true, false],
      "get_knowledge_version_original": [true, false, true, false],
      "download_knowledge_original": [true, false, true, false],
      "set_ai_policy": [false, false, true, false],
      "set_embed_settings": [false, false, true, false],
      "list_inboxes": [true, false, true, false],
      // Not idempotent: the second call with the same address is refused, not absorbed. And not openWorld —
      // it writes one row here; what it creates is reachable from the internet, but creating it sends nothing.
      "create_inbox": [false, false, false, false],
      // Not destructive: `retired: false` restores the address exactly and the conversations behind it are never
      // touched, which is the whole reason there is no delete. Idempotent: both fields name an absolute end
      // state, and a second close keeps the first one's timestamp rather than restarting it.
      "update_inbox": [false, false, true, false],
      "get_people_overview": [true, false, true, false],
      "list_staff": [true, false, true, false],
      "set_staff_status": [false, true, true, false],
      // Not destructive: promoting the account back restores the role, and the grants a demotion makes live
      // again were never touched — where `set_staff_status` ends sessions and keys for good.
      "set_staff_role": [false, false, true, false],
      // Not destructive: a revoked grant is put back by granting it again, and nothing else goes with it.
      "set_staff_inbox_access": [false, false, true, false],
      "get_export_summary": [true, false, true, false],
      // A read: the one row it writes is the activity log's record of the export, as the screen's Download writes.
      "export_data": [true, false, true, false],
      "get_updates": [true, false, true, false],
      // It pulls a build and restarts this install; a failed update rolls itself back, so not destructive.
      "apply_update": [false, false, false, true],
    };
    const registered = tools(admin);
    expect(Object.keys(expected)).toEqual([...registered.keys()]);
    for (const [name, [readOnlyHint, destructiveHint, idempotentHint, openWorldHint]] of Object.entries(expected)) {
      expect(registered.get(name)!.annotations, name).toEqual({ readOnlyHint, destructiveHint, idempotentHint, openWorldHint });
    }
  });

  /** Every write insists on the version or revision the caller last read; none of them defaults it. */
  it("require their concurrency argument rather than defaulting it", () => {
    const registered = tools(admin);
    const required: Record<string, string> = {
      "send_message": "expectedVersion",
      "update_conversation": "expectedVersion",
      "return_conversation_to_agent": "expectedVersion",
      "request_ai_run": "expectedVersion",
      "publish_knowledge": "expectedRevision",
      "withdraw_knowledge": "expectedRevision",
      "set_ai_policy": "expectedRevision",
      "set_embed_settings": "expectedRevision",
    };
    for (const [name, field] of Object.entries(required)) {
      const args: Record<string, unknown> = { id: randomUUID(), mode: "off", kind: "summary", body: "x", requestId: randomUUID(), active: true, effectiveFrom: new Date().toISOString(), effectiveUntil: null, supersedesVersionId: null };
      delete args[field];
      expect(() => registered.get(name)!.schema.parse(args), `${name} accepted a call with no ${field}`).toThrow();
    }
  });
});

describe("answering a conversation", () => {
  it("sends a reply once per request ID, refuses a stranger and refuses a stale version", async () => {
    const thread = await conversation();
    const send = (actor: StaffUser, args: Record<string, unknown> = {}) => call(actor, "send_message", {
      id: thread.id, body: "We are open weekdays.", kind: "outgoing", requestId: randomUUID(), expectedVersion: thread.version, ...args,
    });

    expect(errorOf(await send(outsider)).code).toBe("resource_not_found");
    expect(errorOf(await send(member, { expectedVersion: thread.version + 5 })).code).toBe("conversation_changed");

    const requestId = randomUUID();
    const sent = await okOf<{ version: number; messages: { body: string; kind: string }[] }>(member, "send_message", {
      id: thread.id, body: "We are open weekdays.", kind: "outgoing", requestId, expectedVersion: thread.version,
    });
    expect(sent.messages.map((message) => message.body)).toContain("We are open weekdays.");

    // The same request ID with the same text sends nothing a second time; with different text it is refused.
    const replay = await okOf<{ messages: unknown[] }>(member, "send_message", {
      id: thread.id, body: "We are open weekdays.", kind: "outgoing", requestId, expectedVersion: sent.version,
    });
    expect(replay.messages.filter((message) => (message as { body: string }).body === "We are open weekdays.")).toHaveLength(1);
    expect(await codeOf(member, "send_message", {
      id: thread.id, body: "Something else entirely.", kind: "outgoing", requestId, expectedVersion: sent.version,
    })).toBe("idempotency_conflict");

    // A note is the same tool with a different kind, and never leaves for the visitor.
    const noted = await okOf<{ messages: { kind: string }[] }>(member, "send_message", {
      id: thread.id, body: "Checked the rota.", kind: "note", requestId: randomUUID(), expectedVersion: sent.version,
    });
    expect(noted.messages.some((message) => message.kind === "note")).toBe(true);
  });

  it("changes status and assignee for the granted operator only, on the version it read", async () => {
    const thread = await conversation();
    expect(await codeOf(outsider, "update_conversation", { id: thread.id, expectedVersion: thread.version, status: "resolved" })).toBe("resource_not_found");
    expect(await codeOf(member, "update_conversation", { id: thread.id, expectedVersion: thread.version + 3, status: "resolved" })).toBe("conversation_changed");
    expect(await codeOf(member, "update_conversation", { id: thread.id, expectedVersion: thread.version, assigneeId: outsider.id })).toBe("invalid_assignee");

    const updated = await okOf<{ status: string; assigneeId: string | null; version: number }>(member, "update_conversation", {
      id: thread.id, expectedVersion: thread.version, status: "resolved", assigneeId: member.id,
    });
    expect(updated).toMatchObject({ status: "resolved", assigneeId: member.id });
    // The same call again is refused rather than applied twice: the version it names has moved.
    expect(await codeOf(member, "update_conversation", { id: thread.id, expectedVersion: thread.version, status: "resolved" })).toBe("conversation_changed");
  });

  it("tags and untags a conversation for the granted operator only, without moving its version", async () => {
    const thread = await conversation();
    expect(await codeOf(outsider, "add_conversation_tag", { id: thread.id, tag: "vip" })).toBe("resource_not_found");
    expect(await codeOf(member, "add_conversation_tag", { id: thread.id, tag: " " })).toBe("invalid_tag");
    const tagged = await okOf<{ tags: string[]; version: number }>(member, "add_conversation_tag", { id: thread.id, tag: "VIP" });
    expect(tagged).toMatchObject({ tags: ["vip"], version: thread.version });
    expect(await codeOf(outsider, "remove_conversation_tag", { id: thread.id, tag: "vip" })).toBe("resource_not_found");
    expect((await okOf<{ tags: string[] }>(member, "remove_conversation_tag", { id: thread.id, tag: "vip" })).tags).toEqual([]);
  });

  it("returns a conversation to the agent only where the inbox is in auto mode", async () => {
    const thread = await conversation();
    expect(await codeOf(outsider, "return_conversation_to_agent", { id: thread.id, expectedVersion: thread.version })).toBe("resource_not_found");
    expect(await codeOf(member, "return_conversation_to_agent", { id: thread.id, expectedVersion: thread.version + 2 })).toBe("conversation_changed");
    // The version is checked before the policy, so this one gets as far as the inbox's mode.
    expect(await codeOf(member, "return_conversation_to_agent", { id: thread.id, expectedVersion: thread.version })).toBe("auto_not_enabled");
  });

  it("requests and dismisses an assistance run as the operator who asked for it", async () => {
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.fixture.test";
    process.env.CODEFOX_AUTH_FEED_SECRET = "f".repeat(40);
    const thread = await conversation();

    // Assistance is off until an administrator says otherwise — through the policy tool, which a member cannot use.
    expect(await codeOf(member, "request_ai_run", { id: thread.id, kind: "reply", requestId: randomUUID(), expectedVersion: thread.version })).toBe("ai_off");
    expect(await codeOf(member, "set_ai_policy", { id: INBOX, mode: "draft", expectedRevision: 0 })).toBe("forbidden");
    expect(await codeOf(admin, "set_ai_policy", { id: INBOX, mode: "draft", expectedRevision: 7 })).toBe("ai_policy_changed");
    expect(await okOf<{ mode: string; revision: number }>(admin, "set_ai_policy", { id: INBOX, mode: "draft", expectedRevision: 0 })).toMatchObject({ mode: "draft", revision: 1 });

    expect(await codeOf(outsider, "request_ai_run", { id: thread.id, kind: "reply", requestId: randomUUID(), expectedVersion: thread.version })).toBe("resource_not_found");
    expect(await codeOf(member, "request_ai_run", { id: thread.id, kind: "reply", requestId: randomUUID(), expectedVersion: thread.version + 4 })).toBe("conversation_changed");

    const requestId = randomUUID();
    const run = await okOf<{ id: string; state: string; kind: string }>(member, "request_ai_run", { id: thread.id, kind: "reply", requestId, expectedVersion: thread.version });
    expect(run).toMatchObject({ kind: "reply", state: "queued" });
    // Deduplicated on the request ID: the same arguments return the same run rather than queuing a second.
    expect((await okOf<{ id: string }>(member, "request_ai_run", { id: thread.id, kind: "reply", requestId, expectedVersion: thread.version })).id).toBe(run.id);

    expect(await codeOf(admin, "dismiss_ai_run", { id: run.id })).toBe("ai_run_unusable");
    expect(await okOf<{ state: string }>(member, "dismiss_ai_run", { id: run.id })).toMatchObject({ state: "dismissed" });
    // Dismissing again is the same outcome, which is what idempotentHint claims.
    expect(await okOf<{ state: string }>(member, "dismiss_ai_run", { id: run.id })).toMatchObject({ state: "dismissed" });
  });

  it("reports an attachment's media type and path, never its storage key", async () => {
    const thread = await conversation();
    const messages = await db.execute(sql`select id from messages where conversation_id = ${thread.id} limit 1`);
    const attachmentId = randomUUID();
    // The upload path is the visitor widget's (`lib/storage`); what this tool answers is the access check and the
    // two facts a caller needs to fetch the bytes, so the row is enough to ask it.
    await db.execute(sql`insert into message_attachments (id, message_id, storage_key, content_type, byte_size)
      values (${attachmentId}, ${String(messages[0]!.id)}, 'inbox/secret-object-key', 'image/png', 12)`);

    expect(await codeOf(outsider, "get_attachment", { id: attachmentId })).toBe("resource_not_found");
    expect(await codeOf(member, "get_attachment", { id: randomUUID() })).toBe("resource_not_found");
    const found = await okOf<Record<string, unknown>>(member, "get_attachment", { id: attachmentId });
    expect(found).toEqual({ id: attachmentId, contentType: "image/png", path: `/api/attachments/${attachmentId}` });
    expect(JSON.stringify(found)).not.toContain("secret-object-key");
  });
});

describe("the knowledge base", () => {
  it("imports, publishes and withdraws for an administrator only, on the revision read", async () => {
    expect(await codeOf(member, "import_knowledge", {
      inboxId: INBOX, title: "Hours", audience: "external", filename: "hours.txt", mediaType: "text/plain",
      content: Buffer.from("Opening hours are weekdays.").toString("base64"),
    })).toBe("forbidden");

    const first = await draft();
    // A second version of the same source needs the revision; without one the service refuses rather than guessing.
    expect(await codeOf(admin, "import_knowledge", {
      inboxId: INBOX, sourceId: first.sourceId, title: "Hours", audience: "external", filename: "hours.txt", mediaType: "text/plain",
      content: Buffer.from("Opening hours are weekdays, nine to six.").toString("base64"),
    })).toBe("knowledge_changed");

    const publishArgs = { id: first.versionId, effectiveFrom: new Date(Date.now() - 1000).toISOString(), effectiveUntil: null, supersedesVersionId: null };
    expect(await codeOf(member, "publish_knowledge", { ...publishArgs, expectedRevision: first.revision })).toBe("forbidden");
    expect(await codeOf(admin, "publish_knowledge", { ...publishArgs, expectedRevision: first.revision + 9 })).toBe("knowledge_changed");
    const published = await okOf<{ revision: number; publishedVersion: { id: string; state: string } }>(admin, "publish_knowledge", { ...publishArgs, expectedRevision: first.revision });
    expect(published.publishedVersion).toMatchObject({ id: first.versionId, state: "published" });

    expect(await codeOf(member, "withdraw_knowledge", { id: first.versionId, expectedRevision: published.revision })).toBe("forbidden");
    expect(await codeOf(admin, "withdraw_knowledge", { id: first.versionId, expectedRevision: first.revision })).toBe("knowledge_changed");
    const withdrawn = await okOf<{ publishedVersion: unknown; versions: { state: string }[] }>(admin, "withdraw_knowledge", { id: first.versionId, expectedRevision: published.revision });
    expect(withdrawn.publishedVersion).toBeNull();
    expect(withdrawn.versions[0]).toMatchObject({ state: "withdrawn" });
  });

  it("describes a version's original without returning its bytes", async () => {
    const version = await draft();
    expect(await codeOf(outsider, "get_knowledge_version_original", { id: version.versionId })).toBe("resource_not_found");
    const original = await okOf<Record<string, unknown>>(member, "get_knowledge_version_original", { id: version.versionId });
    expect(original).toMatchObject({
      versionId: version.versionId, filename: "hours.txt", mediaType: "text/plain", byteLength: 41,
      path: `/api/knowledge/versions/${version.versionId}/original`,
    });
    expect(JSON.stringify(original)).not.toContain("Opening hours");
  });
});

describe("administration", () => {
  it("changes the widget for an administrator only, on the revision read", async () => {
    expect(await codeOf(member, "set_embed_settings", { id: INBOX, expectedRevision: 0, title: "Support" })).toBe("forbidden");
    expect(await codeOf(admin, "set_embed_settings", { id: INBOX, expectedRevision: 4, title: "Support" })).toBe("embed_settings_changed");
    const saved = await okOf<{ title: string; revision: number }>(admin, "set_embed_settings", { id: INBOX, expectedRevision: 0, title: "Support", launcherPosition: "left" });
    expect(saved).toMatchObject({ revision: 1, title: "Support", launcherPosition: "left" });
    expect(await getEmbedSettings(db, admin, INBOX)).toMatchObject({ title: "Support", launcherPosition: "left", revision: 1 });
  });

  it("lists staff and enables or disables an account for an administrator only", async () => {
    expect(await codeOf(member, "list_staff")).toBe("auth.forbidden");
    expect(await codeOf(member, "set_staff_status", { id: outsider.id, active: false })).toBe("auth.forbidden");

    const listed = await okOf<{ staff: { email: string; inboxIds: string[] }[] }>(admin, "list_staff");
    expect(listed.staff.map((entry) => entry.email)).toEqual(["admin@example.test", "member@example.test", "outsider@example.test"]);
    expect(listed.staff.find((entry) => entry.email === "member@example.test")!.inboxIds).toEqual([INBOX]);
    // Nothing about a credential travels in the answer, not even a hash column.
    expect(JSON.stringify(listed)).not.toMatch(/passwordHash|password_hash|\$argon/);

    expect(await gatewayActor(db, member.id)).not.toBeNull();
    expect(await okOf<{ status: string }>(admin, "set_staff_status", { id: member.id, active: false })).toMatchObject({ status: "deactivated" });
    // The account's gateway calls stop resolving on the next request.
    expect(await gatewayActor(db, member.id)).toBeNull();
    expect(await okOf<{ status: string }>(admin, "set_staff_status", { id: member.id, active: false })).toMatchObject({ status: "deactivated" });
    // No concurrency argument, and none needed: the invariant refuses the one call that cannot be taken back.
    expect(await codeOf(admin, "set_staff_status", { id: admin.id, active: false })).toBe("auth.last_admin");
  });

  /**
   * The attack this names: a member promoting themselves.
   *
   * A role is the widest thing in this product — an administrator reads every inbox and manages every account —
   * so the check has to be the service's, which is what `setUserRole` calling `requireLiveAdmin` means. And the
   * refusal that cannot be negotiated is the other direction: the last active administrator stays one, so no
   * sequence of calls leaves an instance nobody can administer.
   */
  it("promotes and demotes for an administrator only, and keeps one administrator standing", async () => {
    expect(await codeOf(member, "set_staff_role", { id: member.id, role: "admin" })).toBe("auth.forbidden");
    expect(await codeOf(admin, "set_staff_role", { id: randomUUID(), role: "admin" })).toBe("resource_not_found");
    expect(() => tools(admin).get("set_staff_role")!.schema.parse({ id: member.id, role: "owner" })).toThrow();

    // The member keeps the grant it was created with: it is inert while the account is an administrator (an
    // administrator reads every inbox) and live again the moment it is a member, which is what makes a demotion
    // reversible rather than a quiet loss of access.
    expect(await okOf(admin, "set_staff_role", { id: member.id, role: "admin" }))
      .toMatchObject({ role: "admin", inboxIds: [INBOX] });
    expect(await okOf(admin, "set_staff_role", { id: member.id, role: "admin" }))
      .toMatchObject({ role: "admin", inboxIds: [INBOX] });
    expect(await okOf(admin, "set_staff_role", { id: member.id, role: "member" }))
      .toMatchObject({ role: "member", inboxIds: [INBOX] });

    // With two administrators either may step down — including into the role themselves. With one, nobody may:
    // not another administrator, and not the last one on their own account.
    expect(await okOf(admin, "set_staff_role", { id: outsider.id, role: "admin" }))
      .toMatchObject({ role: "admin", inboxIds: [] });
    expect(await okOf(admin, "set_staff_role", { id: admin.id, role: "member" })).toMatchObject({ role: "member" });
    expect(await codeOf(outsider, "set_staff_role", { id: outsider.id, role: "member" })).toBe("auth.last_admin");
    // A deactivated administrator is not an administrator for this purpose, so the one active one is still last.
    await okOf(outsider, "set_staff_role", { id: admin.id, role: "admin" });
    await okOf(outsider, "set_staff_status", { id: admin.id, active: false });
    expect(await codeOf(outsider, "set_staff_role", { id: outsider.id, role: "member" })).toBe("auth.last_admin");
  });

  /**
   * The attack this names: a member granting themselves an inbox.
   *
   * Inbox access is the thing that decides which conversations a key can read at all, so a tool able to write it
   * without the administrator check would make every other access check in this product advisory. The check is
   * the service's — `setInboxAccess` calls `requireLiveAdmin` — and the tool has none of its own, so the route
   * and the tool cannot drift into disagreeing about who may grant.
   */
  it("grants and revokes a member's inbox for an administrator only, and refuses a target that is not one", async () => {
    const second = randomUUID();
    await db.execute(sql`insert into inboxes (id, name, slug) values (${second}, 'Billing', 'billing')`);

    expect(await codeOf(member, "set_staff_inbox_access", { id: member.id, inboxId: second, action: "grant" })).toBe("auth.forbidden");
    expect(await codeOf(outsider, "set_staff_inbox_access", { id: outsider.id, inboxId: INBOX, action: "grant" })).toBe("auth.forbidden");
    expect(await db.execute(sql`select count(*)::int as count from inbox_grants where inbox_id = ${second}`)).toEqual([{ count: 0 }]);

    expect(await okOf(admin, "set_staff_inbox_access", { id: outsider.id, inboxId: second, action: "grant" })).toEqual({ result: "granted" });
    expect(await okOf(admin, "set_staff_inbox_access", { id: outsider.id, inboxId: second, action: "grant" })).toEqual({ result: "unchanged" });
    expect((await okOf<{ staff: { id: string; inboxIds: string[] }[] }>(admin, "list_staff")).staff
      .find((entry) => entry.id === outsider.id)!.inboxIds).toEqual([second]);

    expect(await okOf(admin, "set_staff_inbox_access", { id: outsider.id, inboxId: second, action: "revoke" })).toEqual({ result: "revoked" });
    expect(await okOf(admin, "set_staff_inbox_access", { id: outsider.id, inboxId: second, action: "revoke" })).toEqual({ result: "unchanged" });

    // An administrator target, an unknown account and an unknown inbox are all refused the same way: an
    // administrator already reads every inbox, so a grant row for one would mean nothing.
    expect(await codeOf(admin, "set_staff_inbox_access", { id: admin.id, inboxId: second, action: "grant" })).toBe("resource_not_found");
    expect(await codeOf(admin, "set_staff_inbox_access", { id: randomUUID(), inboxId: second, action: "grant" })).toBe("resource_not_found");
    expect(await codeOf(admin, "set_staff_inbox_access", { id: member.id, inboxId: randomUUID(), action: "grant" })).toBe("resource_not_found");
    // And a deactivated account cannot be given access it would resume on being re-enabled.
    await db.execute(sql`update users set status = 'deactivated' where id = ${outsider.id}`);
    expect(await codeOf(admin, "set_staff_inbox_access", { id: outsider.id, inboxId: second, action: "grant" })).toBe("resource_not_found");
  });

  /**
   * Managing a channel over MCP: the half that was missing while `create_inbox` was the only channel write.
   *
   * What is guarded here is the loop closing in both directions — an agent can read a channel's state and
   * conversation count out of `list_inboxes` and then change the two things that are changeable — and that the two
   * things that are not changeable stay that way: the address, which is the uniqueness constraint and the half
   * of a link already given out, and the conversations, which a retirement must leave exactly where they are.
   */
  it("renames a channel and closes and reopens its address, for an administrator only", async () => {
    const created = await okOf<{ id: string; slug: string }>(admin, "create_inbox", { name: "Support", slug: "support" });

    expect(await codeOf(member, "update_inbox", { id: created.id, name: "Mine now" })).toBe("auth.forbidden");
    expect(await codeOf(admin, "update_inbox", { id: randomUUID(), name: "Nowhere" })).toBe("resource_not_found");
    // A body that asks for nothing is refused rather than quietly answered: an agent that sent one meant
    // something by it.
    expect(await codeOf(admin, "update_inbox", { id: created.id })).toBe("invalid_request");
    // The address is not a field here or anywhere; the strict schema refuses it before the service is reached.
    expect(() => tools(admin).get("update_inbox")!.schema.parse({ id: created.id, slug: "elsewhere" })).toThrow();

    const renamed = await okOf<{ name: string; slug: string; chatUrl: string }>(admin, "update_inbox", { id: created.id, name: "Second Line" });
    expect(renamed).toMatchObject({ name: "Second Line", slug: "support", chatUrl: "https://communications.example.test/chat/support" });

    const closed = await okOf<{ retiredAt: string | null }>(admin, "update_inbox", { id: created.id, retired: true });
    expect(closed.retiredAt).toEqual(expect.any(String));
    // A second close keeps the first one's timestamp: "closed since" is a thing an operator reads, and a repeat
    // from an agent that did not notice must not restart it.
    expect(await okOf<{ retiredAt: string }>(admin, "update_inbox", { id: created.id, retired: true })).toMatchObject({ retiredAt: closed.retiredAt });
    // And a closed channel is refused at the address, which is what the retirement is for.
    await expect(startVisitorSession(db, { inboxSlug: "support", name: "Visitor" })).rejects.toMatchObject({ code: "inbox_retired", status: 410 });

    expect(await okOf<{ retiredAt: string | null; name: string }>(admin, "update_inbox", { id: created.id, retired: false }))
      .toMatchObject({ retiredAt: null, name: "Second Line" });
    await expect(startVisitorSession(db, { inboxSlug: "support", name: "Visitor" })).resolves.toMatchObject({ token: expect.any(String) });
  });

  it("reads each channel's state and conversation count back through inbox.list", async () => {
    const thread = await conversation();
    expect(thread.id).toEqual(expect.any(String));
    // The member sees the one channel they are granted, with its count; the seeded General inbox is that one.
    const seen = await okOf<{ inboxes: { slug: string; conversations: number; retiredAt: string | null }[] }>(member, "list_inboxes");
    expect(seen.inboxes).toEqual([{
      id: INBOX, name: "General", slug: "general", chatUrl: "https://communications.example.test/chat/general", retiredAt: null, conversations: 1,
      // What the Channels screen adds (GET /api/channels is the same read): the open queue by medium, no number,
      // no Slack mirror, and an agent that is off.
      open: { total: 1, web: 1, whatsapp: 0, inSlack: 0 }, whatsapp: null, slack: null,
      agent: { mode: "off", name: "Assistant", status: "off", handling: 0 },
    }]);

    // Retiring is visible on the read and leaves the conversation where it was: nothing is orphaned by closing
    // an address, which is the reason this is a timestamp and not a delete.
    await okOf(admin, "update_inbox", { id: INBOX, retired: true });
    const after = await okOf<{ inboxes: { conversations: number; retiredAt: string | null }[] }>(member, "list_inboxes");
    expect(after.inboxes[0]).toMatchObject({ conversations: 1, retiredAt: expect.any(String) });
    expect(await getConversation(db, admin, thread.id)).toMatchObject({ id: thread.id });
  });

  it("summarises an export for an administrator without inlining it", async () => {
    const thread = await conversation();
    await okOf(member, "send_message", { id: thread.id, body: "We are open weekdays.", kind: "outgoing", requestId: randomUUID(), expectedVersion: thread.version });
    await draft();

    expect(await codeOf(member, "get_export_summary")).toBe("forbidden");
    const summary = await okOf<{ counts: Record<string, number>; storedBytes: Record<string, number>; path: string; inboxes: unknown[] }>(admin, "get_export_summary");
    expect(summary).toMatchObject({ path: "/api/export" });
    expect(summary.counts).toMatchObject({ contacts: 1, conversations: 1, messages: 2, attachments: 0, knowledgeSources: 1, knowledgeVersions: 1, knowledgeChunks: 1 });
    expect(summary.storedBytes).toMatchObject({ attachments: 0, knowledgeOriginals: 41 });
    // The whole point of the summary: no message text, no extracted text, no base64 original.
    expect(JSON.stringify(summary)).not.toMatch(/Opening hours|open weekdays|originalBase64/);
  });

  it("reads the people overview as the operator, scoped to their inboxes", async () => {
    const thread = await conversation();
    await okOf(member, "send_message", { id: thread.id, body: "We are open weekdays.", kind: "outgoing", requestId: randomUUID(), expectedVersion: thread.version });
    const overview = await okOf<{ people: { id: string; replies: number }[]; team: { replies: number } }>(member, "get_people_overview");
    expect(overview.people.find((person) => person.id === member.id)).toMatchObject({ replies: 1 });
    expect(overview.team.replies).toBe(1);
    // The same tool for somebody granted nothing counts nothing: a member never learns the size of an inbox they
    // were not given.
    expect(await okOf<{ team: { replies: number; open: number } }>(outsider, "get_people_overview")).toMatchObject({ team: { replies: 0, open: 0 } });
  });
});

/**
 * The tools that brought the rest of the workspace's screens to MCP (`lib/mcp/mcp-parity.json`),
 * against the real services: each refuses whom its screen's route refuses and does what the route does.
 */
describe("the rest of the workspace", () => {
  it("list_assignees answers the owner picker for a granted inbox, and not-found for anyone else", async () => {
    const answer = await okOf<{ assignees: { id: string }[] }>(member, "list_assignees", { inboxId: INBOX });
    expect(answer.assignees.map((person) => person.id).sort()).toEqual([admin.id, member.id].sort());
    expect(await codeOf(outsider, "list_assignees", { inboxId: INBOX })).toBe("resource_not_found");
  });

  it("export_data hands a manager the export as a JSON file and records it, and refuses a member", async () => {
    expect(await codeOf(member, "export_data")).toBe("forbidden");
    const result = await call(admin, "export_data") as unknown as { structuredContent: Record<string, unknown>; attachments: { resource: { blob: string } }[] };
    expect(result.structuredContent).toMatchObject({ mimeType: "application/json", inline: true });
    expect(JSON.parse(Buffer.from(result.attachments[0]!.resource.blob, "base64").toString("utf8"))).toMatchObject({ organisationName: "Example team" });
    expect(await db.execute(sql`select actor_user_id from audit_events where action = 'data_exported'`)).toEqual([{ actor_user_id: admin.id }]);
  });

  it("get_updates is a manager's", async () => {
    expect(await codeOf(member, "get_updates")).toBe("auth.forbidden");
  });
});
