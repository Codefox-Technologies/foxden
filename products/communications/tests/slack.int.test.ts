import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handoff } from "@/lib/ai/agent";
import { policyRow } from "@/lib/ai/policy";
import { login, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants } from "@/lib/db/schema";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { directBackend } from "@/lib/slack/direct";
import { processSlackDeliveries } from "@/lib/slack/outbox";
import { actOnSlackDelivery, getSlackInboxSettings, listSlackDeliveries, setSlackInboxSettings } from "@/lib/slack/settings";
import { GET as settingsGet, PATCH as settingsPatch } from "@/app/api/inboxes/[id]/slack/route";
import { POST as checkPost } from "@/app/api/inboxes/[id]/slack/check/route";
import { GET as deliveriesGet } from "@/app/api/slack/deliveries/route";
import { GET as manifestGet } from "@/app/api/slack/manifest/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { startFakeSlack, type FakeSlack } from "./fakes/slack";

const INBOX = "00000000-0000-4000-8000-000000000001";
let db: Database;
let close: () => Promise<void>;
let fake: FakeSlack;
let admin: StaffUser;
let member: StaffUser;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = "https://chat.example.test";
  process.env.ORG_NAME = "Example team";
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
  fake = await startFakeSlack();
});
afterAll(async () => {
  await fake.close();
  await close();
});
beforeEach(async () => {
  await resetTestDatabase();
  fake.reset();
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Admin", role: "admin" });
  member = await provisionUser(db, { email: "member@example.test", password: "member-password-12", name: "Member", role: "member" });
  await db.insert(inboxGrants).values({ inboxId: INBOX, userId: member.id });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const backend = () => directBackend(fake.fetch);
const deliver = (worker = "worker-a") => processSlackDeliveries(db, backend(), { worker });

async function webhook(url = fake.webhookUrl(), extra: Partial<Parameters<typeof setSlackInboxSettings>[2]> = {}) {
  const current = await getSlackInboxSettings(db, admin, INBOX);
  return setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: current.revision, delivery: "webhook", webhookUrl: url, ...extra });
}

async function visitorWrites(name = "Sam Lee", body = "Can we get a quote for 40 seats with SSO?", email?: string) {
  const session = await startVisitorSession(db, { inboxSlug: "general", name, email });
  const view = await sendVisitorMessage(db, session.token, { body, requestId: randomUUID() });
  return { token: session.token, conversationId: view.id! };
}

// Time travel for the queue, not for the clock: the channel's pacing row and a delivery's next attempt become due now.
async function openChannels() {
  await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
  await db.execute(sql`update slack_deliveries set next_attempt_at = clock_timestamp() where state in ('pending', 'failed')`);
}

async function deliveries() {
  return (await db.execute(sql`select id, conversation_id, kind, state, attempts, last_error, ref, dedupe_key, next_attempt_at, extract(epoch from next_attempt_at - clock_timestamp()) as due_in from slack_deliveries order by seq`)) as unknown as {
    id: string; conversation_id: string | null; kind: string; state: string; attempts: number; last_error: string | null; ref: Record<string, unknown>; dedupe_key: string | null; due_in: number;
  }[];
}

describe("the hook at the needs-people moments", () => {
  it("a handoff writes exactly one delivery in its own transaction, and a rolled-back one writes none", async () => {
    const { conversationId } = await visitorWrites();
    await db.execute(sql`update conversations set handled_by = 'agent' where id = ${conversationId}`);
    await webhook();
    expect(await deliveries()).toEqual([]);
    const policy = await policyRow(db, INBOX);
    await db.transaction(async (tx) => {
      expect(await handoff(tx as unknown as Database, conversationId, "missing_evidence", policy)).toBe(true);
    });
    const [row, ...rest] = await deliveries();
    expect(rest).toEqual([]);
    const audit = await db.execute(sql`select id from audit_events where conversation_id = ${conversationId} and action = 'agent_handoff'`);
    const message = await db.execute(sql`select id from messages where conversation_id = ${conversationId} and kind = 'incoming'`);
    expect(row).toMatchObject({ kind: "webhook_notice", state: "pending", dedupe_key: `webhook:handoff:${audit[0]!.id}`, ref: { event: "handoff", reason: "missing_evidence", messageId: message[0]!.id } });

    await db.execute(sql`update conversations set handled_by = 'agent' where id = ${conversationId}`);
    await expect(db.transaction(async (tx) => {
      await handoff(tx as unknown as Database, conversationId, "budget", policy);
      throw new Error("roll it back");
    })).rejects.toThrow("roll it back");
    expect(await deliveries()).toHaveLength(1);
  });
});

describe("what leaves for Slack", () => {
  const SENTINEL = { name: "Zelda Sentinelname", email: "sentinel@visitor.example", subject: "SENTINEL-SUBJECT-4411", message: "SENTINEL-MESSAGE-7731" };

  it("at metadata nothing the visitor wrote or is reaches Slack, even for a notice queued at full", async () => {
    await webhook();
    await visitorWrites(SENTINEL.name, `${SENTINEL.subject} ${SENTINEL.message}`, SENTINEL.email);
    const current = await getSlackInboxSettings(db, admin, INBOX);
    await setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: current.revision, content: "metadata" });
    await visitorWrites(`${SENTINEL.name} Two`, SENTINEL.message, SENTINEL.email);
    expect(await deliver()).toBe(1);
    await openChannels();
    expect(await deliver()).toBe(1);
    expect(fake.posts).toHaveLength(2);
    const sent = JSON.stringify(fake.posts);
    for (const value of [...Object.values(SENTINEL), "Zelda"]) expect(sent).not.toContain(value);
    expect(fake.posts[0]!.body.text).toBe("A visitor needs a person · General");
    // Nor does the outbox itself hold any of it: ids and codes only.
    expect(JSON.stringify(await deliveries())).not.toMatch(/SENTINEL|Zelda|sentinel@/);
  });
});

describe("delivery", () => {
  it("honours Retry-After on a 429 without spending an attempt, for the whole channel", async () => {
    const url = fake.webhookUrl();
    await webhook(url);
    fake.reply(url, { status: 429, headers: { "retry-after": "2" } });
    await visitorWrites();
    expect(await deliver()).toBe(1);
    const [row] = await deliveries();
    expect(row).toMatchObject({ state: "failed", attempts: 0, last_error: "rate_limited" });
    expect(Number(row!.due_in)).toBeGreaterThan(1.5);
    const pacing = await db.execute(sql`select extract(epoch from next_post_at - clock_timestamp()) as closed_for from slack_pacing`);
    expect(Number(pacing[0]!.closed_for)).toBeGreaterThan(1.5);
    expect(await deliver()).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect(await deliver()).toBe(1);
    expect(fake.posts).toHaveLength(1);
    expect((await deliveries())[0]).toMatchObject({ state: "sent", attempts: 0, last_error: null });
  });

  it("turning delivery off cancels what is queued and keeps no URL", async () => {
    await webhook();
    await visitorWrites();
    const current = await getSlackInboxSettings(db, admin, INBOX);
    const view = await setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: current.revision, delivery: "off" });
    expect(view).toMatchObject({ delivery: "off", webhookUrl: { set: false, hint: null }, waiting: 0 });
    expect((await deliveries())[0]).toMatchObject({ state: "cancelled", last_error: "delivery_off" });
    const stored = await db.execute(sql`select webhook_url_box from slack_inbox_settings`);
    expect(stored[0]!.webhook_url_box).toBeNull();
    expect(await deliver()).toBe(0);
  });

  it("Retry now and Discard from Unsent updates, administrators only", async () => {
    const url = fake.webhookUrl();
    await webhook(url);
    fake.reply(url, { status: 400, body: "invalid_payload" });
    await visitorWrites("Ana", "first");
    await visitorWrites("Ben", "second");
    await deliver();
    const list = await listSlackDeliveries(db, admin);
    expect(list.map((d) => [d.state, d.lastError])).toEqual([["dead", "invalid_payload"], ["pending", null]]);
    await expect(listSlackDeliveries(db, member)).rejects.toMatchObject({ status: 403 });
    await expect(actOnSlackDelivery(db, member, list[0]!.id, "retry")).rejects.toMatchObject({ status: 403 });
    expect((await actOnSlackDelivery(db, admin, list[1]!.id, "discard")).map((d) => d.state)).toEqual(["dead"]);
    expect((await actOnSlackDelivery(db, admin, list[0]!.id, "retry")).map((d) => d.state)).toEqual(["pending"]);
    await expect(actOnSlackDelivery(db, admin, list[1]!.id, "retry")).rejects.toMatchObject({ code: "slack_delivery_changed" });
    await openChannels();
    await deliver();
    expect(fake.posts.map((p) => p.body.blocks[0]!.text!.text)).toEqual(["*Ana* needs a person\n>first"]);
    expect(await listSlackDeliveries(db, admin)).toEqual([]);
  });
});

describe("settings and Send test", () => {
  it("writes with the revision last read, by an administrator, audits field names, and refuses each bad field in a sentence", async () => {
    await expect(setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, delivery: "webhook" })).rejects.toMatchObject({ code: "invalid_slack_settings", message: expect.stringMatching(/webhook URL/) });
    await expect(setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, delivery: "webhook", webhookUrl: "https://example.com/hook" })).rejects.toMatchObject({ message: expect.stringMatching(/hooks\.slack\.com/) });
    const view = await webhook(fake.webhookUrl(), { content: "metadata", mention: "here" });
    expect(view).toMatchObject({ revision: 1, delivery: "webhook", content: "metadata", mention: "here", webhookUrl: { set: true, hint: "https://hooks.slack.com/services/T…/B…/••••" } });
    await expect(setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, content: "full" })).rejects.toMatchObject({ code: "slack_settings_changed", status: 409 });
    await expect(setSlackInboxSettings(db, member, { inboxId: INBOX, expectedRevision: 1, content: "full" })).rejects.toMatchObject({ status: 403, message: "Only managers can change Slack." });
    await expect(setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, mention: "group" })).rejects.toMatchObject({ message: expect.stringMatching(/user group's ID/) });
    await expect(setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, mention: "group", mentionGroupId: "@sales" })).rejects.toMatchObject({ message: expect.stringMatching(/starts with S/) });
    expect(await getSlackInboxSettings(db, member, INBOX)).toMatchObject({ revision: 1, content: "metadata" });
    const audit = await db.execute(sql`select actor_user_id, details from audit_events where action = 'slack_inbox_settings_changed'`);
    expect(audit.map((a) => [a.actor_user_id, (a.details as { fields: string[] }).fields.sort()])).toEqual([[admin.id, ["content", "delivery", "mention", "webhookUrl"]]]);
  });

  it("the webhook URL appears in no API response, audit row, delivery row or log line", async () => {
    const url = fake.webhookUrl("secretpart9876");
    const secret = "secretpart9876";
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    }
    const session = await login(db, { email: "admin@example.test", password: "admin-password-12" });
    const cookie = `communications_session=${encodeURIComponent(session.token)}`;
    const context = { params: Promise.resolve({ id: INBOX }) };
    const headers = { cookie, "X-Communications-User": admin.id, origin: "https://chat.example.test", "content-type": "application/json" };
    const bodies: string[] = [];
    const patch = await settingsPatch(new Request("https://chat.example.test/api/inboxes/x/slack", { method: "PATCH", headers, body: JSON.stringify({ expectedRevision: 0, delivery: "webhook", webhookUrl: url }) }), context);
    expect(patch.status).toBe(200);
    bodies.push(await patch.text());
    const bad = await settingsPatch(new Request("https://chat.example.test/api/inboxes/x/slack", { method: "PATCH", headers, body: JSON.stringify({ expectedRevision: 1, webhookUrl: `${url}?x` }) }), context);
    expect(bad.status).toBe(400);
    bodies.push(await bad.text());
    const check = await checkPost(new Request("https://chat.example.test/api/inboxes/x/slack/check", { method: "POST", headers, body: "{}" }), context);
    expect(check.status).toBe(202);
    bodies.push(await check.text());
    // The test goes through; then Slack removes the webhook, so a notice meets a rejection.
    await deliver();
    fake.reply(url, { status: 404, body: "no_service" });
    await visitorWrites();
    await openChannels();
    await deliver();
    expect((await deliveries()).map((d) => [d.kind, d.state])).toEqual([["test", "sent"], ["webhook_notice", "held"]]);
    bodies.push(await (await settingsGet(new Request("https://chat.example.test/api/inboxes/x/slack", { headers }), context)).text());
    bodies.push(await (await deliveriesGet(new Request("https://chat.example.test/api/slack/deliveries", { headers }))).text());
    bodies.push(await (await manifestGet(new Request("https://chat.example.test/api/slack/manifest?variant=notifications", { headers }))).text());
    const audit = await db.execute(sql`select details from audit_events`);
    const rows = await db.execute(sql`select * from slack_deliveries`);
    const stored = await db.execute(sql`select webhook_url_box from slack_inbox_settings`);
    for (const text of [...bodies, JSON.stringify(audit), JSON.stringify(rows), JSON.stringify(stored), ...lines]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain("B0FAKEHOOK");
    }
    expect(JSON.parse(bodies[0]!).data.webhookUrl).toEqual({ set: true, hint: "https://hooks.slack.com/services/T…/B…/••••" });
    expect(fake.posts).toHaveLength(1);
  });
});
