import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { returnToAgent } from "@/lib/ai/agent";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants, inboxes } from "@/lib/db/schema";
import {
  getConversation,
  getWorkspace,
  listAssignees,
  listConversations,
  sendStaffMessage,
  updateConversation,
} from "@/lib/domain/staff";
import {
  getVisitorConversation,
  resolveVisitorSession,
  sendVisitorMessage,
  startVisitorSession,
} from "@/lib/domain/visitor";
import {
  deactivateTestUser,
  expireTestVisitorSession,
  prepareTestDatabase,
  resetTestDatabase,
  TEST_DATABASE_URL,
} from "./helpers/database";
import { afterTransactionStatement } from "./helpers/transactions";
import { eraseVisitor } from "@/lib/domain/erase";

type Fixture = {
  admin: StaffUser;
  firstMember: StaffUser;
  secondMember: StaffUser;
  firstInboxId: string;
  secondInboxId: string;
  firstToken: string;
  secondToken: string;
  conversationId: string;
};

const inboxId = "00000000-0000-4000-8000-000000000001";

describe("durable conversations and visitor isolation", () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = "https://communications.example.test";
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => resetTestDatabase());
  afterAll(async () => close?.());

  async function waitForBlockedConversationWrite(): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const rows = await db.execute(sql`
        select exists (
          select 1 from pg_stat_activity
          where datname = current_database()
            and pid <> pg_backend_pid()
            and state = 'active'
            and wait_event_type = 'Lock'
            and query ilike '%from conversations c%'
        ) as blocked
      `);
      if (rows[0]?.blocked === true) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Timed out waiting for a blocked conversation write");
  }

  async function fixture(): Promise<Fixture> {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const firstMember = await provisionUser(db, { email: "one@example.test", name: "One", password: "long-password-two", role: "member" });
    const secondMember = await provisionUser(db, { email: "two@example.test", name: "Two", password: "long-password-three", role: "member" });
    const firstInboxId = randomUUID();
    const secondInboxId = randomUUID();
    await db.insert(inboxes).values([
      { id: firstInboxId, name: "Support", slug: "support" },
      { id: secondInboxId, name: "Success", slug: "success" },
    ]);
    await db.insert(inboxGrants).values([
      { inboxId: firstInboxId, userId: firstMember.id },
      { inboxId: secondInboxId, userId: secondMember.id },
    ]);
    const first = await startVisitorSession(db, { inboxSlug: "support", name: "First visitor", email: "same@example.test" });
    const second = await startVisitorSession(db, { inboxSlug: "success", name: "Second visitor", email: "same@example.test" });
    const sent = await sendVisitorMessage(db, first.token, { body: "Need support", requestId: randomUUID() });
    const detail = await getConversation(db, admin, sent.id!);
    await sendStaffMessage(db, admin, detail.id, { body: "Private context", kind: "note", requestId: randomUUID(), expectedVersion: detail.version });
    const afterNote = await getConversation(db, admin, sent.id!);
    await sendStaffMessage(db, admin, afterNote.id, { body: "We can help", kind: "outgoing", requestId: randomUUID(), expectedVersion: afterNote.version });
    return { admin, firstMember, secondMember, firstInboxId, secondInboxId, firstToken: first.token, secondToken: second.token, conversationId: sent.id! };
  }

  it("ships a General inbox in the migration and returns a scoped workspace", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "long-password-two", role: "member" });
    const [general] = await db.select().from(inboxes).where(sql`${inboxes.slug} = 'general'`);
    await db.insert(inboxGrants).values({ inboxId: general!.id, userId: member.id });

    expect((await getWorkspace(db, admin)).inboxes.map((inbox) => inbox.slug)).toContain("general");
    expect((await getWorkspace(db, member)).inboxes.map((inbox) => inbox.slug)).toEqual(["general"]);
  });

  it("scopes staff reads and search to live inbox grants and rejects stale deactivated actors", async () => {
    const f = await fixture();
    await expect(getConversation(db, f.secondMember, f.conversationId)).rejects.toMatchObject({ status: 404 });
    expect((await listConversations(db, f.secondMember, { search: "Need support" })).items).toEqual([]);
    expect((await listConversations(db, f.firstMember, { search: "Need support" })).items).toHaveLength(1);

    const current = await getConversation(db, f.firstMember, f.conversationId);
    await deactivateTestUser(db, f.firstMember.id);
    await expect(getConversation(db, f.firstMember, f.conversationId)).rejects.toMatchObject({ status: 404 });
    await expect(listConversations(db, f.firstMember, {})).rejects.toMatchObject({ status: 404 });
    await expect(getWorkspace(db, f.firstMember)).rejects.toMatchObject({ status: 404 });
    await expect(sendStaffMessage(db, f.firstMember, f.conversationId, { body: "Stale", kind: "note", requestId: randomUUID(), expectedVersion: current.version }))
      .rejects.toMatchObject({ status: 404 });
    await expect(updateConversation(db, f.firstMember, f.conversationId, { status: "resolved", expectedVersion: current.version }))
      .rejects.toMatchObject({ status: 404 });
  });

  it("searches middle incoming, outgoing and note history once per accessible conversation", async () => {
    const f = await fixture();
    const hidden = await sendVisitorMessage(db, f.secondToken, { body: "Hello", requestId: randomUUID() });
    for (const [id, token] of [[f.conversationId, f.firstToken], [hidden.id!, f.secondToken]]) {
      await sendVisitorMessage(db, token!, { body: "incoming-reference-741", requestId: randomUUID() });
      let current = await getConversation(db, f.admin, id!);
      for (const kind of ["outgoing", "note", "note"] as const) {
        current = await sendStaffMessage(db, f.admin, id!, { body: `${kind}-reference-741`, kind, requestId: randomUUID(), expectedVersion: current.version });
      }
      await sendVisitorMessage(db, token!, { body: "Thanks for the update", requestId: randomUUID() });
    }
    for (const search of ["incoming-reference", "outgoing-reference", "note-reference", "reference-741"]) {
      const page = await listConversations(db, f.firstMember, { search });
      expect(page.items.map((item) => item.id)).toEqual([f.conversationId]);
      expect(page.nextCursor).toBeNull();
      expect((await listConversations(db, f.admin, { search })).items).toHaveLength(2);
      expect((await listConversations(db, f.firstMember, { search, inboxId: f.secondInboxId })).items).toEqual([]);
    }
  });

  it("isolates visitor sessions and never projects internal notes", async () => {
    const f = await fixture();
    const first = await getVisitorConversation(db, f.firstToken);
    const second = await getVisitorConversation(db, f.secondToken);
    expect(first.id).toBe(f.conversationId);
    expect(first.messages.map((message) => message.body)).toEqual(["Need support", "We can help"]);
    expect(second).toMatchObject({ id: null, messages: [] });
    expect(await resolveVisitorSession(db, f.firstToken)).toMatchObject({ inboxSlug: "support" });
    const contactCounts = await db.execute(sql`select count(*)::int as count from contacts where email = 'same@example.test'`);
    expect(contactCounts[0]?.count).toBe(2);
    expect(await resolveVisitorSession(db, "invalid-token")).toBeNull();
  });

  it("stores only visitor token digests and expires sessions after 30 days", async () => {
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(29.9 * 24 * 60 * 60 * 1000);
    const digest = createHash("sha256").update(session.token).digest("hex");
    const rows = await db.execute(sql`select token_digest from visitor_sessions`);
    expect(rows[0]?.token_digest).toBe(digest);
    expect(rows[0]?.token_digest).not.toContain(session.token);
    await expireTestVisitorSession(db, digest);
    expect(await resolveVisitorSession(db, session.token)).toBeNull();
    await expect(getVisitorConversation(db, session.token)).rejects.toMatchObject({ status: 404 });
  });

  it("paginates public history after excluding newer internal notes", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const conversation = await sendVisitorMessage(db, session.token, { body: "Oldest", requestId: randomUUID() });
    const sessionRows = await db.execute(sql`select id from visitor_sessions where conversation_id = ${conversation.id}`);
    const visitorSessionId = String(sessionRows[0]!.id);
    await db.execute(sql`
      insert into messages (id, conversation_id, kind, body, author_name, visitor_session_id, request_id, created_at)
      select gen_random_uuid(), ${conversation.id}, 'incoming', 'public-' || n, 'Visitor', ${visitorSessionId}, gen_random_uuid(), now() + n * interval '1 second'
      from generate_series(1, 100) n
    `);
    await db.execute(sql`
      insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, created_at)
      select gen_random_uuid(), ${conversation.id}, 'note', 'private-' || n, ${admin.name}, ${admin.id}, gen_random_uuid(), now() + (1000 + n) * interval '1 second'
      from generate_series(1, 100) n
    `);

    const firstPage = await getVisitorConversation(db, session.token);
    expect(firstPage.messages).toHaveLength(100);
    expect(firstPage.messages.every((message) => message.kind === "incoming")).toBe(true);
    expect(firstPage.olderCursor).not.toBeNull();
    const olderPage = await getVisitorConversation(db, session.token, firstPage.olderCursor!);
    expect(olderPage.messages.map((message) => message.body)).toEqual(["Oldest"]);
    expect(olderPage.olderCursor).toBeNull();
  });

  it("deduplicates visitor and staff request IDs and rejects changed retries", async () => {
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const requestId = randomUUID();
    const first = await sendVisitorMessage(db, session.token, { body: "Can someone help?", requestId });
    await sendVisitorMessage(db, session.token, { body: "Can someone help?", requestId });
    expect((await getVisitorConversation(db, session.token)).messages).toHaveLength(1);
    await expect(sendVisitorMessage(db, session.token, { body: "Changed", requestId }))
      .rejects.toMatchObject({ code: "idempotency_conflict", status: 409 });

    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const detail = await getConversation(db, admin, first.id!);
    const staffRequestId = randomUUID();
    await sendStaffMessage(db, admin, detail.id, { body: "Answer", kind: "outgoing", requestId: staffRequestId, expectedVersion: detail.version });
    await sendStaffMessage(db, admin, detail.id, { body: "Answer", kind: "outgoing", requestId: staffRequestId, expectedVersion: detail.version });
    await expect(sendStaffMessage(db, admin, detail.id, { body: "Different", kind: "note", requestId: staffRequestId, expectedVersion: detail.version }))
      .rejects.toMatchObject({ code: "idempotency_conflict", status: 409 });
  });

  it("serializes simultaneous first visitor sends into one thread and one message", async () => {
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const requestId = randomUUID();
    const [one, two] = await Promise.all([
      sendVisitorMessage(db, session.token, { body: "Only once", requestId }),
      sendVisitorMessage(db, session.token, { body: "Only once", requestId }),
    ]);
    expect(one.id).toBe(two.id);
    const counts = await db.execute(sql`select count(*)::int as conversations, (select count(*)::int from messages) as messages from conversations`);
    expect(counts[0]).toMatchObject({ conversations: 1, messages: 1 });
  });

  it("rolls back the actual staff send and accepts the same request on retry", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const first = await sendVisitorMessage(db, session.token, { body: "Waiting for help", requestId: randomUUID() });
    const before = await getConversation(db, admin, first.id!);
    const auditBefore = await db.execute(sql`select * from audit_events where conversation_id = ${before.id} order by id`);
    const request = { body: "Retry me", kind: "outgoing" as const, requestId: randomUUID(), expectedVersion: before.version };
    let injected = false;
    const failing = afterTransactionStatement(db, async (statement, transaction) => {
      if (!statement.includes("insert into audit_events")) return;
      // Observe all three domain writes before aborting their actual transaction.
      const inside = await transaction.execute(sql`
        select c.version, c.assignee_id, c.waiting_since,
          (select count(*)::int from messages where request_id = ${request.requestId}::uuid) as sent,
          (select count(*)::int from audit_events where conversation_id = c.id) as audits
        from conversations c where c.id = ${before.id}
      `);
      expect(inside[0]).toMatchObject({ version: before.version + 1, assignee_id: admin.id, waiting_since: null, sent: 1, audits: auditBefore.length + 1 });
      injected = true;
      throw new Error("simulated failure after service writes");
    });
    await expect(sendStaffMessage(failing, admin, before.id, request)).rejects.toThrow("simulated failure after service writes");
    expect(injected).toBe(true);
    expect(before.assigneeId).toBeNull();
    expect(before.waitingSince).not.toBeNull();
    expect(await getConversation(db, admin, before.id)).toEqual(before);
    expect(await db.execute(sql`select * from audit_events where conversation_id = ${before.id} order by id`)).toEqual(auditBefore);
    expect(await db.execute(sql`select id from messages where request_id = ${request.requestId}::uuid`)).toHaveLength(0);

    const retried = await sendStaffMessage(db, admin, before.id, request);
    expect(retried).toMatchObject({ version: before.version + 1, assigneeId: admin.id, waitingSince: null });
    expect(retried.messages.filter((message) => message.body === request.body)).toHaveLength(1);
    expect(await db.execute(sql`select id from audit_events where conversation_id = ${before.id}`)).toHaveLength(auditBefore.length + 1);
  });

  it("allows only one same-version takeover and requires ownership for public replies", async () => {
    const f = await fixture();
    const current = await getConversation(db, f.admin, f.conversationId);
    const firstTakeover = updateConversation(db, f.firstMember, current.id, { expectedVersion: current.version, assigneeId: f.firstMember.id });
    const secondTakeover = updateConversation(db, f.admin, current.id, { expectedVersion: current.version, assigneeId: f.admin.id });
    const results = await Promise.allSettled([firstTakeover, secondTakeover]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "conversation_changed", status: 409 });

    const owned = await getConversation(db, f.admin, current.id);
    const other = owned.assigneeId === f.firstMember.id ? f.admin : f.firstMember;
    await expect(sendStaffMessage(db, other, current.id, { body: "Cannot reply", kind: "outgoing", requestId: randomUUID(), expectedVersion: owned.version }))
      .rejects.toMatchObject({ status: 409 });
  });

  it.each([
    ["deactivated", sql`update users set status = 'deactivated' where id = `],
    ["demoted", sql`update users set role = 'member' where id = `],
  ] as const)("rejects a write when an administrator is %s while waiting on the conversation lock", async (_change, updatePrefix) => {
    const f = await fixture();
    const before = await db.execute(sql`
      select c.version, c.status, c.assignee_id,
        (select count(*)::int from messages where conversation_id = c.id) as message_count,
        (select count(*)::int from audit_events where conversation_id = c.id) as audit_count
      from conversations c where c.id = ${f.conversationId}
    `);
    const locker = createDatabase(TEST_DATABASE_URL);
    let releaseLock!: () => void;
    let reportLocked!: () => void;
    const release = new Promise<void>((resolve) => { releaseLock = resolve; });
    const locked = new Promise<void>((resolve) => { reportLocked = resolve; });
    const lockTask = locker.db.transaction(async (transaction) => {
      await transaction.execute(sql`select id from conversations where id = ${f.conversationId} for update`);
      reportLocked();
      await release;
    });

    try {
      await locked;
      const attemptedWrite = sendStaffMessage(db, f.admin, f.conversationId, {
        body: "Must not commit",
        kind: "note",
        requestId: randomUUID(),
        expectedVersion: Number(before[0]!.version),
      });
      await waitForBlockedConversationWrite();
      await db.execute(sql`${updatePrefix}${f.admin.id}`);
      releaseLock();
      await lockTask;
      await expect(attemptedWrite).rejects.toMatchObject({ status: 404 });
    } finally {
      releaseLock();
      await lockTask.catch(() => undefined);
      await locker.close();
    }

    const after = await db.execute(sql`
      select c.version, c.status, c.assignee_id,
        (select count(*)::int from messages where conversation_id = c.id) as message_count,
        (select count(*)::int from audit_events where conversation_id = c.id) as audit_count
      from conversations c where c.id = ${f.conversationId}
    `);
    expect(after[0]).toEqual(before[0]);
  });

  it("does not skip staff or visitor messages that differ only below millisecond precision", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const conversation = await sendVisitorMessage(db, session.token, { body: "Replaced fixture", requestId: randomUUID() });
    const sessionRows = await db.execute(sql`select id from visitor_sessions where conversation_id = ${conversation.id}`);
    await db.execute(sql`delete from messages where conversation_id = ${conversation.id}`);
    await db.execute(sql`
      insert into messages (id, conversation_id, kind, body, author_name, visitor_session_id, request_id, created_at)
      select gen_random_uuid(), ${conversation.id}, 'incoming', 'micro-' || n, 'Visitor', ${sessionRows[0]!.id}, gen_random_uuid(),
        '2030-01-01 00:00:00.123000+00'::timestamptz + n * interval '1 microsecond'
      from generate_series(1, 101) n
    `);

    const visitorFirst = await getVisitorConversation(db, session.token);
    const visitorSecond = await getVisitorConversation(db, session.token, visitorFirst.olderCursor!);
    expect(new Set([...visitorFirst.messages, ...visitorSecond.messages].map((message) => message.id)).size).toBe(101);

    const staffFirst = await getConversation(db, admin, conversation.id!);
    const staffSecond = await getConversation(db, admin, conversation.id!, staffFirst.olderCursor!);
    expect(new Set([...staffFirst.messages, ...staffSecond.messages].map((message) => message.id)).size).toBe(101);
  });

  it("does not skip conversations that differ only below millisecond precision", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    await db.execute(sql`
      with generated as materialized (
        select gen_random_uuid() as contact_id, gen_random_uuid() as conversation_id, n
        from generate_series(1, 51) n
      ), inserted_contacts as (
        insert into contacts (id, name)
        select contact_id, 'Contact ' || n from generated
      )
      insert into conversations (id, inbox_id, contact_id, subject, preview, updated_at)
      select conversation_id, '00000000-0000-4000-8000-000000000001', contact_id,
        'Subject ' || n, 'Preview ' || n,
        '2030-01-01 00:00:00.123000+00'::timestamptz + n * interval '1 microsecond'
      from generated
    `);

    await db.execute(sql`
      insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id)
      select gen_random_uuid(), c.id, 'note', 'historical-page-match', ${admin.name}, ${admin.id}, gen_random_uuid()
      from conversations c cross join generate_series(1, 2)
    `);
    const first = await listConversations(db, admin, { search: "historical-page-match" });
    const second = await listConversations(db, admin, { search: "historical-page-match", cursor: first.nextCursor! });
    expect(first.items).toHaveLength(50);
    expect(second.items).toHaveLength(1);
    expect(new Set([...first.items, ...second.items].map((conversation) => conversation.id)).size).toBe(51);
  });

  it("preserves waitingSince on notes and reassignment, clears it on reply, and reopens on inbound", async () => {
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const first = await sendVisitorMessage(db, session.token, { body: "First", requestId: randomUUID() });
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "long-password-two", role: "member" });
    const general = (await getWorkspace(db, admin)).inboxes.find((inbox) => inbox.slug === "general")!;
    await db.insert(inboxGrants).values({ inboxId: general.id, userId: member.id });

    const initial = await getConversation(db, admin, first.id!);
    const waitingSince = initial.waitingSince;
    await sendVisitorMessage(db, session.token, { body: "Second", requestId: randomUUID() });
    const secondInbound = await getConversation(db, admin, first.id!);
    expect(secondInbound.waitingSince).toBe(waitingSince);
    const assigned = await updateConversation(db, admin, first.id!, { expectedVersion: secondInbound.version, assigneeId: member.id });
    expect(assigned.waitingSince).toBe(waitingSince);
    const noted = await sendStaffMessage(db, member, first.id!, { body: "Note", kind: "note", requestId: randomUUID(), expectedVersion: assigned.version });
    expect(noted.waitingSince).toBe(waitingSince);
    const replied = await sendStaffMessage(db, member, first.id!, { body: "Reply", kind: "outgoing", requestId: randomUUID(), expectedVersion: noted.version });
    expect(replied.waitingSince).toBeNull();
    const resolved = await updateConversation(db, member, first.id!, { expectedVersion: replied.version, status: "resolved" });
    const reopened = await sendVisitorMessage(db, session.token, { body: "Still here", requestId: randomUUID() });
    expect(reopened.status).toBe("open");
    const reopenedStaff = await getConversation(db, admin, first.id!);
    expect(reopenedStaff.waitingSince).not.toBeNull();
    expect(reopenedStaff.version).toBe(resolved.version + 1);
  });

  it("rejects ineligible assignees and persists through a fresh database connection", async () => {
    const f = await fixture();
    const current = await getConversation(db, f.admin, f.conversationId);
    await expect(updateConversation(db, f.admin, current.id, { expectedVersion: current.version, assigneeId: f.secondMember.id }))
      .rejects.toMatchObject({ status: 400 });

    const fresh = createDatabase(TEST_DATABASE_URL);
    try {
      expect((await getConversation(fresh.db, f.admin, current.id)).messages.map((message) => message.body))
        .toEqual(["Need support", "Private context", "We can help"]);
    } finally {
      await fresh.close();
    }
  });

  it("offers as assignees exactly the people the PATCH accepts, and refuses a disabled one", async () => {
    const f = await fixture();
    const agent = await provisionUser(db, { email: "agent@example.test", name: "Agent", password: "long-password-four", role: "member" });
    await db.execute(sql`update users set kind = 'agent' where id = ${agent.id}`);
    await db.insert(inboxGrants).values({ inboxId: f.firstInboxId, userId: agent.id });

    // An admin sees every inbox, a member only a granted one; the agent principal and the ungranted member are out.
    const offered = await listAssignees(db, f.firstMember, f.firstInboxId);
    expect(offered).toEqual([
      { id: f.admin.id, name: "Admin", email: "admin@example.test" },
      { id: f.firstMember.id, name: "One", email: "one@example.test" },
    ]);
    expect((await listAssignees(db, f.admin, f.secondInboxId)).map((person) => person.id)).toEqual([f.admin.id, f.secondMember.id]);
    // A member asking about an inbox they cannot see learns nothing about it.
    await expect(listAssignees(db, f.secondMember, f.firstInboxId)).rejects.toMatchObject({ status: 404 });

    const current = await getConversation(db, f.admin, f.conversationId);
    const assigned = await updateConversation(db, f.admin, current.id, { expectedVersion: current.version, assigneeId: f.firstMember.id });
    expect(assigned.assigneeId).toBe(f.firstMember.id);

    await deactivateTestUser(db, f.firstMember.id);
    expect((await listAssignees(db, f.admin, f.firstInboxId)).map((person) => person.id)).toEqual([f.admin.id]);
    const back = await updateConversation(db, f.admin, current.id, { expectedVersion: assigned.version, assigneeId: null });
    await expect(updateConversation(db, f.admin, current.id, { expectedVersion: back.version, assigneeId: f.firstMember.id }))
      .rejects.toMatchObject({ status: 400, code: "invalid_assignee" });
  });

  it("flips agent-held conversations to people on reply, note, assignment or status, and returns them explicitly", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const session = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const started = await sendVisitorMessage(db, session.token, { body: "Is the office open?", requestId: randomUUID() });
    const conversation = await getConversation(db, admin, started.id!);
    await db.execute(sql`insert into ai_policies (inbox_id, mode, revision) values (${inboxId}, 'auto', 1)`);
    await db.execute(sql`update conversations set handled_by = 'agent' where id = ${conversation.id}`);
    let current = await getConversation(db, admin, conversation.id);
    expect(current.handledBy).toBe("agent");
    current = await sendStaffMessage(db, admin, conversation.id, { body: "I have this.", kind: "outgoing", expectedVersion: current.version, requestId: randomUUID() });
    expect(current.handledBy).toBe("people");
    expect(await db.execute(sql`select 1 from audit_events where conversation_id = ${conversation.id} and action = 'taken_over'`)).toHaveLength(1);
    current = await returnToAgent(db, admin, conversation.id, current.version);
    expect(current.handledBy).toBe("agent");
    expect(await db.execute(sql`select 1 from audit_events where conversation_id = ${conversation.id} and action = 'returned_to_agent'`)).toHaveLength(1);
    current = await updateConversation(db, admin, conversation.id, { expectedVersion: current.version, status: "waiting" });
    expect(current.handledBy).toBe("people");
    await expect(returnToAgent(db, admin, conversation.id, current.version - 1)).rejects.toMatchObject({ code: "conversation_changed" });
    await db.execute(sql`update ai_policies set mode = 'draft' where inbox_id = ${inboxId}`);
    await expect(returnToAgent(db, admin, conversation.id, current.version)).rejects.toMatchObject({ code: "auto_not_enabled" });
  });

  it("erases a visitor: their conversations, messages and contact, for a manager only, leaving one audit row", async () => {
    const f = await fixture();
    const other = await sendVisitorMessage(db, f.secondToken, { body: "Different visitor", requestId: randomUUID() });
    await expect(eraseVisitor(db, f.firstMember, f.conversationId)).rejects.toMatchObject({ status: 403 });
    const [{ contact_id: contactId }] = (await db.execute(sql`select contact_id from conversations where id = ${f.conversationId}`)) as unknown as { contact_id: string }[];

    expect(await eraseVisitor(db, f.admin, f.conversationId)).toEqual({ conversations: 1 });
    expect(await db.execute(sql`select 1 from conversations where contact_id = ${contactId}`)).toHaveLength(0);
    expect(await db.execute(sql`select 1 from messages where conversation_id = ${f.conversationId}`)).toHaveLength(0);
    expect(await db.execute(sql`select 1 from contacts where id = ${contactId}`)).toHaveLength(0);
    expect(await db.execute(sql`select actor_user_id, details from audit_events where action = 'visitor_erased'`)).toEqual([{ actor_user_id: f.admin.id, details: { conversations: 1 } }]);
    // Somebody else's conversation is untouched, and the erased one is simply gone.
    expect((await getConversation(db, f.admin, other.id!)).id).toBe(other.id);
    await expect(eraseVisitor(db, f.admin, f.conversationId)).rejects.toMatchObject({ status: 404 });
  });
});
