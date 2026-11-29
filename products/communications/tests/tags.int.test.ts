import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { login, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants, inboxes } from "@/lib/db/schema";
import {
  addConversationTag,
  getConversation,
  listConversations,
  listTags,
  removeConversationTag,
  TAGS_PER_CONVERSATION,
} from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { DELETE as untagRoute, POST as tagRoute } from "@/app/api/conversations/[id]/tags/route";
import { GET as tagsRoute } from "@/app/api/tags/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

const BASE_URL = "https://communications.example.test";

describe("conversation tags", () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = BASE_URL;
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => resetTestDatabase());
  afterAll(async () => close?.());

  async function fixture(): Promise<{ admin: StaffUser; member: StaffUser; outsider: StaffUser; supportId: string; successId: string; conversationId: string; otherId: string }> {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const member = await provisionUser(db, { email: "one@example.test", name: "One", password: "long-password-two", role: "member" });
    const outsider = await provisionUser(db, { email: "two@example.test", name: "Two", password: "long-password-three", role: "member" });
    const supportId = randomUUID();
    const successId = randomUUID();
    await db.insert(inboxes).values([{ id: supportId, name: "Support", slug: "support" }, { id: successId, name: "Success", slug: "success" }]);
    await db.insert(inboxGrants).values([{ inboxId: supportId, userId: member.id }, { inboxId: successId, userId: outsider.id }]);
    const first = await startVisitorSession(db, { inboxSlug: "support", name: "First visitor" });
    const second = await startVisitorSession(db, { inboxSlug: "success", name: "Second visitor" });
    const one = await sendVisitorMessage(db, first.token, { body: "Need support", requestId: randomUUID() });
    const two = await sendVisitorMessage(db, second.token, { body: "Need success", requestId: randomUUID() });
    return { admin, member, outsider, supportId, successId, conversationId: one.id!, otherId: two.id! };
  }

  const audits = async (id: string) => (await db.execute(sql`
    select action, actor_user_id, details from audit_events where conversation_id = ${id} and action like 'tag_%' order by created_at, id
  `)).map((row) => ({ action: row.action, actor: row.actor_user_id, tag: (row.details as { tag: string }).tag }));

  it("adds a tag normalised, once, without moving the version, and audits it", async () => {
    const f = await fixture();
    const before = await getConversation(db, f.member, f.conversationId);
    const tagged = await addConversationTag(db, f.member, f.conversationId, { tag: "  Billing   Issue " });
    expect(tagged.tags).toEqual(["billing issue"]);
    expect(tagged.version).toBe(before.version);
    // The same word typed another way is the same tag: nothing added, nothing audited.
    expect((await addConversationTag(db, f.member, f.conversationId, { tag: "BILLING issue" })).tags).toEqual(["billing issue"]);
    expect((await addConversationTag(db, f.admin, f.conversationId, { tag: "refund" })).tags).toEqual(["billing issue", "refund"]);
    expect(await audits(f.conversationId)).toEqual([
      { action: "tag_added", actor: f.member.id, tag: "billing issue" },
      { action: "tag_added", actor: f.admin.id, tag: "refund" },
    ]);
  });

  it("refuses an empty or over-long tag and an eleventh one", async () => {
    const f = await fixture();
    await expect(addConversationTag(db, f.admin, f.conversationId, { tag: "   " })).rejects.toMatchObject({ status: 400, code: "invalid_tag" });
    await expect(addConversationTag(db, f.admin, f.conversationId, { tag: "x".repeat(33) })).rejects.toMatchObject({ status: 400, code: "invalid_tag" });
    expect((await addConversationTag(db, f.admin, f.conversationId, { tag: "x".repeat(32) })).tags).toHaveLength(1);
    for (let n = 1; n < TAGS_PER_CONVERSATION; n += 1) await addConversationTag(db, f.admin, f.conversationId, { tag: `tag ${n}` });
    await expect(addConversationTag(db, f.admin, f.conversationId, { tag: "one too many" })).rejects.toMatchObject({ status: 409, code: "too_many_tags" });
    // At the cap, a tag it already carries is still a no-op rather than a refusal.
    expect((await addConversationTag(db, f.admin, f.conversationId, { tag: "Tag 1" })).tags).toHaveLength(TAGS_PER_CONVERSATION);
  });

  it("keeps the cap under concurrent adds", async () => {
    const f = await fixture();
    for (let n = 1; n < TAGS_PER_CONVERSATION; n += 1) await addConversationTag(db, f.admin, f.conversationId, { tag: `tag ${n}` });
    const results = await Promise.allSettled(["last a", "last b", "last c"].map((tag) => addConversationTag(db, f.admin, f.conversationId, { tag })));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((await getConversation(db, f.admin, f.conversationId)).tags).toHaveLength(TAGS_PER_CONVERSATION);
  });

  it("refuses staff who cannot see the inbox, as not found, and writes nothing", async () => {
    const f = await fixture();
    await addConversationTag(db, f.admin, f.conversationId, { tag: "vip" });
    await expect(addConversationTag(db, f.outsider, f.conversationId, { tag: "spam" })).rejects.toMatchObject({ status: 404 });
    await expect(removeConversationTag(db, f.outsider, f.conversationId, { tag: "vip" })).rejects.toMatchObject({ status: 404 });
    expect((await getConversation(db, f.admin, f.conversationId)).tags).toEqual(["vip"]);
    expect(await audits(f.conversationId)).toHaveLength(1);
    // Nor does the outsider learn the tag exists.
    expect((await listTags(db, f.outsider, {})).tags).toEqual([]);
    expect((await listConversations(db, f.outsider, { tag: "vip" })).items).toEqual([]);
  });

  it("goes with the conversation when it is deleted", async () => {
    const f = await fixture();
    await addConversationTag(db, f.admin, f.conversationId, { tag: "billing" });
    await db.execute(sql`delete from conversations where id = ${f.conversationId}`);
    expect((await db.execute(sql`select count(*)::int as count from conversation_tags`))[0]?.count).toBe(0);
  });

  describe("over HTTP", () => {
    async function call(handler: (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>, method: string, path: string, user: StaffUser, password: string, body?: unknown, id = "") {
      const session = await login(db, { email: user.email, password });
      const headers = new Headers({ cookie: `communications_session=${session.token}`, origin: BASE_URL, "X-Communications-User": user.id });
      if (body !== undefined) headers.set("content-type", "application/json");
      const response = await handler(new Request(new URL(path, BASE_URL), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
      return { status: response.status, body: await response.json() as Record<string, any> };
    }

    it("adds, lists and removes a tag through the routes, and refuses a member without the inbox", async () => {
      const f = await fixture();
      const added = await call(tagRoute, "POST", `/api/conversations/${f.conversationId}/tags`, f.member, "long-password-two", { tag: "Refund" }, f.conversationId);
      expect(added).toMatchObject({ status: 200, body: { data: { id: f.conversationId, tags: ["refund"] } } });

      const listed = await call((request) => tagsRoute(request), "GET", `/api/tags?inboxId=${f.supportId}`, f.member, "long-password-two");
      expect(listed.body.data).toEqual({ tags: [{ tag: "refund", conversations: 1 }] });

      const refused = await call(tagRoute, "POST", `/api/conversations/${f.conversationId}/tags`, f.outsider, "long-password-three", { tag: "spam" }, f.conversationId);
      expect(refused.status).toBe(404);

      const removed = await call(untagRoute, "DELETE", `/api/conversations/${f.conversationId}/tags?tag=${encodeURIComponent("Refund")}`, f.member, "long-password-two", undefined, f.conversationId);
      expect(removed).toMatchObject({ status: 200, body: { data: { tags: [] } } });

      const invalid = await call(tagRoute, "POST", `/api/conversations/${f.conversationId}/tags`, f.member, "long-password-two", { tag: "" }, f.conversationId);
      expect(invalid).toMatchObject({ status: 400, body: { error: { code: "invalid_tag" } } });
    });
  });
});
