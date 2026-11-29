import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ASSISTANCE_CORPUS_VERSION, recordEvaluation } from "@/lib/ai/evaluations";
import { login, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants, inboxes } from "@/lib/db/schema";
import { getConversation } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { GET as policyGet, PATCH as policyPatch } from "@/app/api/inboxes/[id]/ai-policy/route";
import { GET as runsGet, POST as runsPost } from "@/app/api/conversations/[id]/ai-runs/route";
import { DELETE as runDelete, GET as runGet } from "@/app/api/ai-runs/[id]/route";
import { POST as messagesPost } from "@/app/api/conversations/[id]/messages/route";
import { deactivateTestUser, prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { gatewayToken } from "./helpers/gateway";

const BASE_URL = "https://communications.example.test";
type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;

function request(method: string, path: string, cookie?: string, actorId?: string, body?: unknown, headers: Record<string, string> = {}): Request {
  const values = new Headers(headers);
  if (cookie) values.set("cookie", cookie);
  if (actorId) values.set("X-Communications-User", actorId);
  if (body !== undefined) values.set("content-type", "application/json");
  return new Request(new URL(path, BASE_URL), { method, headers: values, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function call(handler: Handler, method: string, path: string, id: string, cookie?: string, actorId?: string, body?: unknown, headers: Record<string, string> = {}) {
  return handler(request(method, path, cookie, actorId, body, headers), { params: Promise.resolve({ id }) });
}

async function json(response: Response): Promise<Record<string, any>> {
  return response.json() as Promise<Record<string, any>>;
}

describe("assistance HTTP transport", () => {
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

  async function cookie(user: StaffUser): Promise<string> {
    const session = await login(db, { email: user.email, password: "a-long-test-password" });
    return `communications_session=${session.token}`;
  }

  async function fixture() {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const other = await provisionUser(db, { email: "other@example.test", name: "Other", password: "a-long-test-password", role: "member" });
    const inboxId = "00000000-0000-4000-8000-000000000001";
    const hiddenInboxId = randomUUID();
    await db.insert(inboxes).values({ id: hiddenInboxId, name: "Hidden", slug: "hidden" });
    await db.insert(inboxGrants).values([{ inboxId, userId: member.id }, { inboxId: hiddenInboxId, userId: other.id }]);
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const sent = await sendVisitorMessage(db, visitor.token, { body: "Can you help?", requestId: randomUUID() });
    const conversation = await getConversation(db, member, sent.id!);
    return { admin, member, other, inboxId, hiddenInboxId, conversation, adminCookie: await cookie(admin), memberCookie: await cookie(member), otherCookie: await cookie(other), visitor };
  }

  it("reads a side-effect-free default and restricts policy mutations to active administrators", async () => {
    const f = await fixture();
    const read = await call(policyGet, "GET", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.memberCookie, f.member.id);
    expect(read.status).toBe(200);
    expect((await json(read)).data).toMatchObject({ inboxId: f.inboxId, mode: "off", revision: 0, providerConfigured: false, aiSource: "off", adminUsageUrl: null });
    expect((await db.execute(sql`select count(*)::int as count from ai_policies`))[0]?.count).toBe(0);

    const memberWrite = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.memberCookie, f.member.id,
      { mode: "draft", expectedRevision: 0 }, { origin: BASE_URL });
    expect(memberWrite.status).toBe(403);
    const wrongOrigin = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "draft", expectedRevision: 0 }, { origin: "https://wrong.example" });
    expect(wrongOrigin.status).toBe(403);
    const wrongIdentity = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.member.id,
      { mode: "draft", expectedRevision: 0 }, { origin: BASE_URL });
    expect((await json(wrongIdentity)).error.code).toBe("staff_session_changed");
    // Draft needs a model: refused while Culpeo is not connected to Codefox Admin, said in words.
    const noModel = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "draft", expectedRevision: 0 }, { origin: BASE_URL });
    expect(noModel.status).toBe(409);
    expect((await json(noModel)).error).toMatchObject({ code: "ai_unavailable", message: expect.stringContaining("Connect Culpeo to Admin") });
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.fixture.test";
    process.env.CODEFOX_AUTH_FEED_SECRET = "f".repeat(40);
    const changed = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "draft", expectedRevision: 0 }, { origin: BASE_URL });
    expect((await json(changed)).data).toMatchObject({ mode: "draft", revision: 1, providerConfigured: true });
    // The per-inbox daily run limit is gone (Codefox Admin owns AI limits): a client still sending it is told, not ignored.
    const retired = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "draft", dailyLimit: 25, expectedRevision: 1 }, { origin: BASE_URL });
    expect(retired.status).toBe(400);
    expect((await json(retired)).error.code).toBe("invalid_ai_policy");
    const stale = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "off", expectedRevision: 0 }, { origin: BASE_URL });
    expect(stale.status).toBe(409);
    expect((await json(stale)).error.code).toBe("ai_policy_changed");
    expect((await call(policyGet, "GET", `/api/inboxes/${f.hiddenInboxId}/ai-policy`, f.hiddenInboxId, f.memberCookie, f.member.id)).status).toBe(404);
  });

  it("strictly validates run requests and exposes disabled policy/provider errors", async () => {
    const f = await fixture();
    const off = await call(runsPost, "POST", `/api/conversations/${f.conversation.id}/ai-runs`, f.conversation.id, f.memberCookie, f.member.id,
      { kind: "reply", requestId: randomUUID(), expectedVersion: f.conversation.version }, { origin: BASE_URL });
    expect(off.status).toBe(409);
    expect((await json(off)).error.code).toBe("ai_off");
    // An inbox switched to draft while Admin was connected, which is then disconnected.
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.fixture.test";
    process.env.CODEFOX_AUTH_FEED_SECRET = "f".repeat(40);
    await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "draft", expectedRevision: 0 }, { origin: BASE_URL });
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    const unavailable = await call(runsPost, "POST", `/api/conversations/${f.conversation.id}/ai-runs`, f.conversation.id, f.memberCookie, f.member.id,
      { kind: "reply", requestId: randomUUID(), expectedVersion: f.conversation.version }, { origin: BASE_URL });
    expect(unavailable.status).toBe(503);
    expect((await json(unavailable)).error.code).toBe("ai_unavailable");
    const invalid = await call(runsPost, "POST", `/api/conversations/${f.conversation.id}/ai-runs`, f.conversation.id, f.memberCookie, f.member.id,
      { kind: "reply", requestId: randomUUID(), expectedVersion: f.conversation.version, surprise: true }, { origin: BASE_URL });
    expect(invalid.status).toBe(400);
    expect((await json(invalid)).error.code).toBe("invalid_ai_request");
    const invalidPolicy = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "automatic", expectedRevision: 1 }, { origin: BASE_URL });
    expect(invalidPolicy.status).toBe(400);
    expect((await json(invalidPolicy)).error.code).toBe("invalid_ai_policy");
    const oversized = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "off", expectedRevision: 1, padding: "x".repeat(65 * 1024) }, { origin: BASE_URL });
    expect(oversized.status).toBe(413);
    expect((await json(oversized)).error.code).toBe("request_too_large");
  });

  it("creates, lists, reads, dismisses, retries and sends runs through guarded routes", async () => {
    const f = await fixture();
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.fixture.test";
    process.env.CODEFOX_AUTH_FEED_SECRET = "f".repeat(40);
    await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "draft", expectedRevision: 0 }, { origin: BASE_URL });
    const requestId = randomUUID();
    const input = { kind: "reply", requestId, expectedVersion: f.conversation.version };
    const created = await call(runsPost, "POST", `/api/conversations/${f.conversation.id}/ai-runs`, f.conversation.id, f.memberCookie, f.member.id, input, { origin: BASE_URL });
    expect(created.status).toBe(201);
    const run = (await json(created)).data;
    expect(created.headers.get("cache-control")).toBe("no-store");
    for (const [handler, path, id] of [
      [policyGet, `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId],
      [runsGet, `/api/conversations/${f.conversation.id}/ai-runs`, f.conversation.id],
      [runGet, `/api/ai-runs/${run.id}`, run.id],
    ] as const) {
      expect((await call(handler, "GET", `${path}?id=${randomUUID()}`, id, f.memberCookie, f.member.id)).status).toBe(400);
      expect((await call(handler, "GET", `${path}?surprise=true`, id, f.memberCookie, f.member.id)).status).toBe(400);
    }
    const retry = await call(runsPost, "POST", `/api/conversations/${f.conversation.id}/ai-runs`, f.conversation.id, f.memberCookie, f.member.id, input, { origin: BASE_URL });
    expect((await json(retry)).data.id).toBe(run.id);
    expect((await json(await call(runsGet, "GET", `/api/conversations/${f.conversation.id}/ai-runs`, f.conversation.id, f.memberCookie, f.member.id))).data.items[0].id).toBe(run.id);
    expect((await json(await call(runGet, "GET", `/api/ai-runs/${run.id}`, run.id, f.adminCookie, f.admin.id))).data).toMatchObject({ id: run.id, requesterId: f.member.id, requesterName: "Member", body: null });
    expect((await call(runGet, "GET", `/api/ai-runs/${run.id}`, run.id, f.otherCookie, f.other.id)).status).toBe(404);
    const deniedDismiss = await call(runDelete, "DELETE", `/api/ai-runs/${run.id}`, run.id, f.adminCookie, f.admin.id, undefined, { origin: BASE_URL });
    expect(deniedDismiss.status).toBe(409);
    const dismissed = await call(runDelete, "DELETE", `/api/ai-runs/${run.id}`, run.id, f.memberCookie, f.member.id, undefined, { origin: BASE_URL });
    expect((await json(dismissed)).data.state).toBe("dismissed");

    const readyId = randomUUID();
    await db.execute(sql`insert into ai_runs (id, inbox_id, conversation_id, actor_user_id, request_id, kind, state, conversation_version, policy_revision, knowledge_revision, body)
      values (${readyId}, ${f.inboxId}, ${f.conversation.id}, ${f.member.id}, ${randomUUID()}::uuid, 'reply', 'ready', ${f.conversation.version}, 1, 0, 'A reviewed answer.')`);
    const messageRequestId = randomUUID();
    const messageInput = { body: "A reviewed answer.", kind: "outgoing", requestId: messageRequestId, expectedVersion: f.conversation.version, aiRunId: readyId };
    const sent = await call(messagesPost, "POST", `/api/conversations/${f.conversation.id}/messages`, f.conversation.id, f.memberCookie, f.member.id,
      messageInput, { origin: BASE_URL });
    expect(sent.status).toBe(201);
    expect((await json(sent)).data.messages.at(-1).body).toBe("A reviewed answer.");
    const retrySend = await call(messagesPost, "POST", `/api/conversations/${f.conversation.id}/messages`, f.conversation.id, f.memberCookie, f.member.id,
      messageInput, { origin: BASE_URL });
    expect(retrySend.status).toBe(201);
    expect((await json(retrySend)).data.messages.filter((message: { body: string }) => message.body === "A reviewed answer.")).toHaveLength(1);
    const conflictingRetry = await call(messagesPost, "POST", `/api/conversations/${f.conversation.id}/messages`, f.conversation.id, f.memberCookie, f.member.id,
      { ...messageInput, body: "Changed after send." }, { origin: BASE_URL });
    expect(conflictingRetry.status).toBe(409);
    expect((await json(conflictingRetry)).error.code).toBe("idempotency_conflict");
  });

  it("rejects stale accounts, invalid identifiers, missing identity and non-staff mutation credentials", async () => {
    const f = await fixture();
    const invalid = await call(runGet, "GET", "/api/ai-runs/not-a-uuid", "not-a-uuid", f.memberCookie, f.member.id);
    expect(invalid.status).toBe(400);
    const missingIdentity = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, undefined,
      { mode: "draft", expectedRevision: 0 }, { origin: BASE_URL });
    expect((await json(missingIdentity)).error.code).toBe("staff_session_changed");
    const visitorMutation = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId,
      `communications_visitor=${f.visitor.token}`, f.admin.id, { mode: "draft", expectedRevision: 0 }, { origin: BASE_URL });
    expect(visitorMutation.status).toBe(401);
    const bearerMutation = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, undefined, f.admin.id,
      { mode: "draft", expectedRevision: 0 }, { origin: BASE_URL, authorization: `Bearer ${gatewayToken(f.admin.id)}` });
    expect(bearerMutation.status).toBe(401);
    await deactivateTestUser(db, f.member.id);
    expect((await call(runsGet, "GET", `/api/conversations/${f.conversation.id}/ai-runs`, f.conversation.id, f.memberCookie, f.member.id)).status).toBe(401);
  });

  it("refuses auto through the route without a passing evaluation and shows the evaluation record to administrators only", async () => {
    const f = await fixture();
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.fixture.test";
    process.env.CODEFOX_AUTH_FEED_SECRET = "f".repeat(40);
    const refused = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "auto", expectedRevision: 0, acknowledged: true }, { origin: BASE_URL });
    expect(refused.status).toBe(409);
    expect((await json(refused)).error.code).toBe("ai_evaluation_required");
    expect((await db.execute(sql`select count(*)::int as count from ai_policies`))[0]?.count).toBe(0);
    const evaluation = await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    const memberRead = await json(await call(policyGet, "GET", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.memberCookie, f.member.id));
    expect(memberRead.data).toMatchObject({ autoStatus: "n/a", evaluationWindowDays: 30, evaluation: null });
    const adminRead = await json(await call(policyGet, "GET", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id));
    expect(adminRead.data.evaluation).toMatchObject({ id: evaluation.id, provider: "admin", cases: 12, passed: 12 });
    const unacknowledged = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "auto", expectedRevision: 0 }, { origin: BASE_URL });
    expect(unacknowledged.status).toBe(400);
    expect((await json(unacknowledged)).error.code).toBe("ai_acknowledgement_required");
    const enabled = await call(policyPatch, "PATCH", `/api/inboxes/${f.inboxId}/ai-policy`, f.inboxId, f.adminCookie, f.admin.id,
      { mode: "auto", expectedRevision: 0, acknowledged: true, agentName: "Desk", autoDailyLimit: 5 }, { origin: BASE_URL });
    expect(enabled.status).toBe(200);
    expect((await json(enabled)).data).toMatchObject({ mode: "auto", revision: 1, agentName: "Desk", autoDailyLimit: 5, autoStatus: "active", evaluation: { id: evaluation.id } });
  });
});
