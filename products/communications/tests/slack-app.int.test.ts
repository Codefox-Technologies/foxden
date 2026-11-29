import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setAiPolicy } from "@/lib/ai/policy";
import { login, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants } from "@/lib/db/schema";
import { getConversation, sendStaffMessage, updateConversation } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { connectSlack, disconnectSlack, getSlackConnection } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";
import { processSlackInbound } from "@/lib/slack/inbound";
import { ECHO_WAIT_MS, processSlackDeliveries, sweepSlackDeliveries } from "@/lib/slack/outbox";
import { checkSlackChannel, getSlackInboxSettings, setSlackInboxSettings } from "@/lib/slack/settings";
import { GET as connectionGet, PUT as connectionPut } from "@/app/api/slack/connection/route";
import { POST as eventsPost } from "@/app/api/slack/events/route";
import { POST as interactivityPost } from "@/app/api/slack/interactivity/route";
import { GET as manifestGet } from "@/app/api/slack/manifest/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { FAKE_SIGNING_SECRET, FAKE_TOKEN, signedSlackRequest, startFakeSlack, type FakeMessage, type FakeSlack } from "./fakes/slack";

const INBOX = "00000000-0000-4000-8000-000000000001";
const CHANNEL = "C0WEBSITE";
const CHANNEL_LINK = `https://fake.slack.com/archives/${CHANNEL}`;
const EVENTS = "https://chat.example.test/api/slack/events";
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
  fake.channel(CHANNEL, { name: "culpeo-website" });
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Ana Ruiz", role: "admin" });
  member = await provisionUser(db, { email: "member@example.test", password: "member-password-12", name: "Ben Member", role: "member" });
  await db.insert(inboxGrants).values({ inboxId: INBOX, userId: member.id });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const backend = () => directBackend(fake.fetch);
const deliver = (worker = "worker-a") => processSlackDeliveries(db, backend(), { worker });

async function connect(token = FAKE_TOKEN, extra: { signingSecret?: string; confirmWorkspaceChange?: boolean } = {}) {
  const current = await getSlackConnection(db, admin);
  return connectSlack(db, backend(), admin, { expectedRevision: current.revision, botToken: token, signingSecret: FAKE_SIGNING_SECRET, ...extra });
}

async function appInbox(extra: Partial<Parameters<typeof setSlackInboxSettings>[2]> = {}, check = true) {
  const current = await getSlackInboxSettings(db, admin, INBOX);
  const view = await setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: current.revision, delivery: "app", channel: CHANNEL_LINK, ...extra });
  if (!check) return view;
  const checked = await checkSlackChannel(db, backend(), admin, INBOX);
  // Check's notice takes the channel's turn like any post; the tests below start with the channel free.
  await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
  return checked;
}

async function visitorWrites(name = "Sam Lee", body = "Can we get a quote for 40 seats with SSO?") {
  const session = await startVisitorSession(db, { inboxSlug: "general", name });
  const view = await sendVisitorMessage(db, session.token, { body, requestId: randomUUID() });
  return { token: session.token, conversationId: view.id! };
}

async function staffSends(conversationId: string, body: string, kind: "outgoing" | "note" = "outgoing", actor = admin) {
  const current = await getConversation(db, actor, conversationId);
  return sendStaffMessage(db, actor, conversationId, { body, kind, requestId: randomUUID(), expectedVersion: current.version });
}

// Time travel for the queue, not for the clock: channels' pacing rows and due deliveries open now.
async function openChannels() {
  await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
  await db.execute(sql`update slack_deliveries set next_attempt_at = clock_timestamp() where state in ('pending', 'failed')`);
}

/** Delivers until nothing more is eligible, opening pacing between passes. */
async function drain(passes = 30) {
  let total = 0;
  for (let i = 0; i < passes; i++) {
    await openChannels();
    const handled = await deliver();
    total += handled;
    if (!handled) break;
  }
  return total;
}

async function deliveries() {
  return (await db.execute(sql`select id, conversation_id, kind, state, attempts, last_error, dedupe_key, slack_ts, ref, extract(epoch from next_attempt_at - clock_timestamp()) as due_in from slack_deliveries where target = 'app' order by seq`)) as unknown as {
    id: string; conversation_id: string; kind: string; state: string; attempts: number; last_error: string | null; dedupe_key: string | null; slack_ts: string | null; ref: Record<string, unknown>; due_in: number;
  }[];
}

// Top-level posts that carry a delivery's marker: the cards. Check's notice is top-level too, and is not one.
const parents = (channel = CHANNEL) => fake.messagesIn(channel).filter((m) => m.threadTs === null && m.blocks[0]?.block_id?.startsWith("cf:"));
const sectionOf = (m: FakeMessage) => m.blocks[0]?.text?.text ?? m.blocks[0]?.elements?.[0]?.text ?? "";

async function sendEvent(envelope: Record<string, unknown>, options: Parameters<typeof signedSlackRequest>[2] = {}) {
  return eventsPost(signedSlackRequest(EVENTS, JSON.stringify(envelope), options));
}

describe("connecting the Slack app", () => {
  it("checks the token with Slack before storing anything, refuses each bad credential in a sentence, and stores both sealed", async () => {
    await expect(connect("not-a-token")).rejects.toMatchObject({ code: "invalid_slack_connection", message: expect.stringMatching(/starts xoxb-/) });
    await expect(connect("xoxb-revoked-0000000000-elsewhere")).rejects.toMatchObject({ code: "invalid_slack_connection", message: expect.stringMatching(/didn't accept this bot token\. Copy/) });
    await expect(connectSlack(db, backend(), admin, { expectedRevision: 0, botToken: FAKE_TOKEN })).rejects.toMatchObject({ message: expect.stringMatching(/Signing Secret too/) });
    await expect(connectSlack(db, backend(), member, { expectedRevision: 0, botToken: FAKE_TOKEN, signingSecret: FAKE_SIGNING_SECRET })).rejects.toMatchObject({ status: 403 });
    expect(await db.execute(sql`select 1 from slack_connections`)).toEqual([]);

    const view = await connect();
    expect(view).toMatchObject({
      state: "active", revision: 1, workspace: { id: "T0FAKETEAM", name: "Fake Workspace" }, bot: { userId: "U0FAKEBOT", id: "B0FAKEBOT" },
      botToken: { set: true }, signingSecret: { set: true }, connectedBy: "Ana Ruiz", httpsAvailable: true,
      requestUrls: { events: "https://chat.example.test/api/slack/events", interactivity: "https://chat.example.test/api/slack/interactivity" },
    });
    const stored = await db.execute(sql`select bot_token_box, signing_secret_box from slack_connections`);
    expect(JSON.stringify(stored)).not.toContain(FAKE_TOKEN);
    expect(JSON.stringify(stored)).not.toContain(FAKE_SIGNING_SECRET);
    const audit = await db.execute(sql`select action, details from audit_events where action like 'slack_%' order by created_at`);
    expect(audit).toEqual([{ action: "slack_connected", details: { transport: "http", source: "settings", workspace: "T0FAKETEAM" } }]);
  });

  it("the bot token and signing secret appear in no API response, audit row, delivery row or log line", async () => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    }
    const session = await login(db, { email: "admin@example.test", password: "admin-password-12" });
    const headers = { cookie: `communications_session=${encodeURIComponent(session.token)}`, "X-Communications-User": admin.id, origin: "https://chat.example.test", "content-type": "application/json" };
    // The route talks to the real Slack: here it is the fake, through the same direct backend.
    vi.stubGlobal("fetch", fake.fetch);
    const bodies: string[] = [];
    const put = await connectionPut(new Request("https://chat.example.test/api/slack/connection", { method: "PUT", headers, body: JSON.stringify({ expectedRevision: 0, botToken: FAKE_TOKEN, signingSecret: FAKE_SIGNING_SECRET }) }));
    expect(put.status).toBe(200);
    bodies.push(await put.text());
    const bad = await connectionPut(new Request("https://chat.example.test/api/slack/connection", { method: "PUT", headers, body: JSON.stringify({ expectedRevision: 1, botToken: "xoxb-not-known-0000000000" }) }));
    expect(bad.status).toBe(400);
    bodies.push(await bad.text());
    vi.unstubAllGlobals();
    await appInbox();
    await visitorWrites();
    await drain();
    bodies.push(await (await connectionGet(new Request("https://chat.example.test/api/slack/connection", { headers }))).text());
    bodies.push(await (await manifestGet(new Request("https://chat.example.test/api/slack/manifest?variant=app", { headers }))).text());
    const everything = [...bodies, JSON.stringify(await db.execute(sql`select * from audit_events`)), JSON.stringify(await db.execute(sql`select * from slack_deliveries`)), JSON.stringify(await db.execute(sql`select * from slack_inbound`)), ...lines];
    for (const text of everything) {
      expect(text).not.toContain(FAKE_TOKEN);
      expect(text).not.toContain(FAKE_SIGNING_SECRET);
    }
    expect(JSON.parse(bodies[0]!).data).toMatchObject({ botToken: { set: true }, signingSecret: { set: true } });
    expect(parents()).toHaveLength(1);
  });

  it("another workspace's token asks first; confirmed, the old workspace's threads and queue are gone and inbox channels need a Check", async () => {
    await connect();
    await appInbox();
    const { conversationId } = await visitorWrites();
    await drain();
    expect(await db.execute(sql`select 1 from slack_threads`)).toHaveLength(1);
    fake.team = { id: "T0OTHERWS", name: "Other Workspace" };
    fake.tokens.add("xoxb-other-0000000000-workspace");
    await expect(connect("xoxb-other-0000000000-workspace")).rejects.toMatchObject({ code: "slack_workspace_change", message: expect.stringMatching(/belongs to Other Workspace, not Fake Workspace/) });
    expect((await getSlackConnection(db, admin)).workspace!.id).toBe("T0FAKETEAM");
    const view = await connect("xoxb-other-0000000000-workspace", { confirmWorkspaceChange: true });
    expect(view.workspace).toEqual({ id: "T0OTHERWS", name: "Other Workspace" });
    expect(await db.execute(sql`select 1 from slack_threads`)).toEqual([]);
    expect(await db.execute(sql`select 1 from slack_deliveries where target = 'app'`)).toEqual([]);
    expect((await getSlackInboxSettings(db, admin, INBOX)).channel!.state).toBe("unchecked");
    expect((await db.execute(sql`select action from audit_events where action like 'slack_%connect%' order by created_at`)).map((a) => a.action)).toEqual(["slack_connected", "slack_disconnected", "slack_connected"]);
    expect(conversationId).toBeTruthy();
  });
});

describe("Slack's requests (spec §5.4)", () => {
  beforeEach(async () => {
    await connect();
  });

  it("answers the URL challenge and records that the Request URL is verified", async () => {
    const response = await sendEvent({ token: "x", challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P", type: "url_verification" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" });
    expect((await getSlackConnection(db, admin)).urlVerifiedAt).not.toBeNull();
  });

  it("refuses a bad signature, a tampered body and a stale timestamp with 401 and no retry; a bad signature shows as degraded", async () => {
    const envelope = JSON.stringify({ type: "url_verification", challenge: "abc" });
    const wrong = await eventsPost(signedSlackRequest(EVENTS, envelope, { secret: "ffffffffffffffffffffffffffffffff" }));
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("x-slack-no-retry")).toBe("1");
    const signed = signedSlackRequest(EVENTS, envelope);
    const tampered = new Request(EVENTS, { method: "POST", headers: signed.headers, body: envelope.replace("abc", "abd") });
    expect((await eventsPost(tampered)).status).toBe(401);
    expect((await getSlackConnection(db, admin)).degraded.badSignatureAt).not.toBeNull();
    await db.execute(sql`update slack_connections set last_error = null, last_error_at = null`);
    const stale = await eventsPost(signedSlackRequest(EVENTS, envelope, { timestamp: Math.floor(Date.now() / 1_000) - 301 }));
    expect(stale.status).toBe(401);
    expect(stale.headers.get("x-slack-no-retry")).toBe("1");
    // A stale request is a replay or a clock, not a wrong secret: it does not say "paste the secret again".
    expect((await getSlackConnection(db, admin)).degraded.badSignatureAt).toBeNull();
    expect((await eventsPost(new Request(EVENTS, { method: "POST", body: envelope }))).status).toBe(401);
    expect((await getSlackConnection(db, admin)).urlVerifiedAt).toBeNull();
  });

  it("a replayed event id is stored once; another workspace's events and ordinary channel chatter are not stored at all, while a reply in a Culpeo thread is", async () => {
    await appInbox();
    await visitorWrites();
    await deliver();
    const [parent] = parents();
    const echo = fake.echoOf(parent!, "Ev0REPLAYED");
    for (let i = 0; i < 3; i++) expect((await sendEvent(echo)).status).toBe(200);
    expect(await db.execute(sql`select dedupe_key, kind from slack_inbound`)).toEqual([{ dedupe_key: "Ev0REPLAYED", kind: "echo" }]);
    expect((await sendEvent({ ...echo, event_id: "Ev0FOREIGN", team_id: "T0SOMEONE" })).status).toBe(200);
    const chatter = { ...echo, event_id: "Ev0CHATTER", event: { type: "message", channel: CHANNEL, user: "U0PERSON", text: "lunch?", ts: "1761.999999" } };
    expect((await sendEvent(chatter)).status).toBe(200);
    // Slice 3 moved this boundary: a reply in a thread Culpeo opened is now kept for the relay, where slices 1 and
    // 2 acknowledged and discarded it. Chatter outside a thread, and another workspace's events, still are not.
    const reply = { ...echo, event_id: "Ev0REPLY", event: { type: "message", channel: CHANNEL, user: "U0PERSON", text: "on it", ts: "1761.999998", thread_ts: parent!.ts } };
    expect((await sendEvent(reply)).status).toBe(200);
    expect(await db.execute(sql`select dedupe_key, kind from slack_inbound order by received_at`)).toEqual([
      { dedupe_key: "Ev0REPLAYED", kind: "echo" },
      { dedupe_key: "Ev0REPLY", kind: "reply" },
    ]);
    expect((await getSlackConnection(db, admin)).lastEventAt).not.toBeNull();
  });

  // Slice 4 made a click on one of our own buttons do something; a payload carrying no action of ours still does
  // not, which is what this pins. What each button does is tests/slack-actions.int.test.ts.
  it("interactivity is signed like events; a verified payload with none of our actions is acknowledged and ignored", async () => {
    const payload = `payload=${encodeURIComponent(JSON.stringify({ type: "block_actions", team: { id: "T0FAKETEAM" } }))}`;
    const ok = await interactivityPost(signedSlackRequest("https://chat.example.test/api/slack/interactivity", payload, { contentType: "application/x-www-form-urlencoded" }));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("");
    const bad = await interactivityPost(signedSlackRequest("https://chat.example.test/api/slack/interactivity", payload, { contentType: "application/x-www-form-urlencoded", secret: "ffffffffffffffffffffffffffffffff" }));
    expect(bad.status).toBe(401);
  });
});

describe("a thread per conversation", () => {
  beforeEach(async () => {
    await connect();
  });

  it("Check joins the channel and posts a notice; a draft inbox's conversation becomes a parent and mirrors in order", async () => {
    const view = await appInbox({ mention: "group", mentionGroupId: "S0SALES1", mentionGroupLabel: "@sales (Sales team)" });
    expect(view).toMatchObject({ delivery: "app", channel: { id: CHANNEL, url: CHANNEL_LINK, label: "culpeo-website", state: "ok" } });
    expect(fake.messagesIn(CHANNEL).map((m) => m.text)).toEqual(["Culpeo will open a thread here for each General conversation that needs people."]);
    // Draft is chosen while Admin is connected (no model, no choice); the inbox then mirrors the same without it.
    vi.stubEnv("CODEFOX_AUTH_ORIGIN", "https://admin.fixture.test");
    vi.stubEnv("CODEFOX_AUTH_FEED_SECRET", "f".repeat(40));
    await setAiPolicy(db, admin, { inboxId: INBOX, mode: "draft", expectedRevision: 0 });
    vi.unstubAllEnvs();
    const { token, conversationId } = await visitorWrites("Sam Lee", "Can we get a quote for 40 seats with SSO?");
    await sendVisitorMessage(db, token, { body: "Do you host in South Africa?", requestId: randomUUID() });
    await staffSends(conversationId, "Hi Sam, Ana here. Yes, 40 seats with SSO is our Team plan.");
    await staffSends(conversationId, "send the Team quote, 40 seats", "note");
    let detail = await getConversation(db, admin, conversationId);
    await updateConversation(db, admin, conversationId, { expectedVersion: detail.version, status: "resolved" });
    await sendVisitorMessage(db, token, { body: "One more thing", requestId: randomUUID() });
    // One card waits at a time: the later changes are the same card, rendered from the conversation when it is sent.
    expect((await deliveries()).map((d) => d.kind)).toEqual(["thread_open", "message", "message", "card", "note", "resolved", "reopened", "message"]);
    await drain();
    expect((await deliveries()).every((d) => d.state === "sent")).toBe(true);

    const [parent, ...others] = fake.messagesIn(CHANNEL).slice(1);
    expect(others.every((m) => m.threadTs === parent!.ts)).toBe(true);
    // As first posted, the card notifies the group; Check's notice was the channel's first post.
    expect(fake.calls.filter((c) => c.method === "chat.postMessage")[1]!.body.text).toBe("<!subteam^S0SALES1> Sam Lee needs a person · General: Can we get a quote for 40 seats with SSO?");
    expect(others.map(sectionOf)).toEqual([
      "*Sam Lee*\nDo you host in South Africa?",
      "*Ana Ruiz*\nHi Sam, Ana here. Yes, 40 seats with SSO is our Team plan.",
      "*Note* · Ana Ruiz\nsend the Team quote, 40 seats",
      expect.stringMatching(/^Resolved by Ana Ruiz · <!date\^\d+\^\{date_short_pretty\} \{time\}\|.+ UTC>\. If Sam Lee writes again, it reopens here\.$/),
      "<!subteam^S0SALES1> *Sam Lee wrote again* · reopened",
      "*Sam Lee*\nOne more thing",
    ]);
    expect(others.filter((m) => m.broadcast).map(sectionOf)).toEqual(["<!subteam^S0SALES1> *Sam Lee wrote again* · reopened"]);
    expect(fake.messagesIn(CHANNEL).every((m) => m.unfurlLinks === false && m.unfurlMedia === false)).toBe(true);
    // The card was updated in place, carries no mention any more, and shows who has it now.
    expect(parent!.updates).toBe(1);
    expect(parent!.text).toBe("Sam Lee needs a person · General: Can we get a quote for 40 seats with SSO?");
    const card = fake.calls.filter((c) => c.method === "chat.update").at(-1)!.body;
    expect(JSON.stringify(card)).not.toContain("subteam");
    // Sent after the reopen, the card shows the conversation as it then stood: Ana's, open again.
    expect(JSON.stringify(card)).toContain("Ana Ruiz is handling this");
    detail = await getConversation(db, admin, conversationId);
    expect(detail.slack).toEqual({ channelLabel: "culpeo-website", channelUrl: CHANNEL_LINK, state: "up_to_date", waiting: 0 });
    const opened = await db.execute(sql`select details from audit_events where action = 'slack_thread_opened'`);
    expect(opened.map((a) => a.details)).toEqual([{ reason: "new" }]);
    expect(await db.execute(sql`select action, details from audit_events where action = 'slack_channel_checked'`)).toEqual([{ action: "slack_channel_checked", details: { target: "app", outcome: "ok" } }]);
  });

  it("at metadata only the card moves: nothing anyone wrote leaves, and a mirror queued at full is cancelled, not sent", async () => {
    await appInbox({ content: "full" });
    const SENTINEL = "SENTINEL-WORDS-8812";
    const { token, conversationId } = await visitorWrites("Zelda Sentinelname", `${SENTINEL} first`);
    await sendVisitorMessage(db, token, { body: `${SENTINEL} queued at full`, requestId: randomUUID() });
    const current = await getSlackInboxSettings(db, admin, INBOX);
    await setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: current.revision, content: "metadata" });
    await staffSends(conversationId, `${SENTINEL} staff reply`);
    await staffSends(conversationId, `${SENTINEL} note`, "note");
    await drain();
    expect((await deliveries()).map((d) => [d.kind, d.state, d.last_error])).toEqual([
      ["thread_open", "sent", null], ["message", "cancelled", "content_changed"], ["card", "sent", null],
    ]);
    const posted = JSON.stringify([fake.messages, fake.calls]);
    expect(posted).not.toContain(SENTINEL);
    expect(posted).not.toContain("Zelda");
    expect(fake.calls.filter((c) => c.method === "chat.update")).toHaveLength(1);
    expect(parents()).toHaveLength(1);
    expect(sectionOf(parents()[0]!)).toBe("*A visitor* needs a person");
    expect(JSON.stringify(fake.calls.filter((c) => c.method === "chat.update").at(-1)!.body)).toMatch(/The visitor wrote <!date.+ · 4 messages/);
    expect(JSON.stringify(await deliveries())).not.toContain(SENTINEL);
  });

  it("one parent under two workers racing, and an uncertain post settled by its own echo", async () => {
    await appInbox();
    const { conversationId } = await visitorWrites();
    await Promise.all([deliver("worker-a"), deliver("worker-b"), deliver("worker-c")]);
    expect(parents()).toHaveLength(1);

    const second = await visitorWrites("Ria Lee", "Second conversation");
    fake.timeoutNext("chat.postMessage");
    await openChannels();
    await deliver();
    // Slack posted it; Culpeo did not hear. The parent waits for its echo instead of posting again.
    expect(parents()).toHaveLength(2);
    const [pending] = (await deliveries()).filter((d) => d.conversation_id === second.conversationId);
    expect(pending).toMatchObject({ kind: "thread_open", state: "failed", last_error: "ambiguous", attempts: 1 });
    expect(Number(pending!.due_in)).toBeGreaterThan(ECHO_WAIT_MS / 1_000 - 5);
    await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
    expect(await deliver()).toBe(0);
    expect((await sendEvent(fake.echoOf(parents()[1]!))).status).toBe(200);
    expect(await processSlackInbound(db, backend())).toBe(1);
    expect((await deliveries()).find((d) => d.id === pending!.id)).toMatchObject({ state: "sent", slack_ts: parents()[1]!.ts });
    expect((await db.execute(sql`select thread_ts from slack_threads where conversation_id = ${second.conversationId}`))[0]!.thread_ts).toBe(parents()[1]!.ts);
    await staffSends(second.conversationId, "Got it");
    await drain();
    expect(parents()).toHaveLength(2);
    expect(fake.messagesIn(CHANNEL).filter((m) => m.threadTs === parents()[1]!.ts).map(sectionOf)).toEqual(["*Ana Ruiz*\nGot it"]);
    expect(conversationId).toBeTruthy();
  });

  it("a revoked token holds everything, new changes are written held, and a working token releases them in order", async () => {
    await appInbox();
    const { token } = await visitorWrites("Sam Lee", "one");
    await deliver();
    fake.tokens.delete(FAKE_TOKEN);
    await sendVisitorMessage(db, token, { body: "two", requestId: randomUUID() });
    await drain();
    expect((await deliveries()).map((d) => [d.state, d.last_error])).toEqual([["sent", null], ["held", "invalid_auth"]]);
    expect(await getSlackConnection(db, admin)).toMatchObject({ state: "token_revoked", held: 1 });
    await sendVisitorMessage(db, token, { body: "three", requestId: randomUUID() });
    expect((await deliveries()).at(-1)).toMatchObject({ state: "held", last_error: "token_revoked" });
    expect((await db.execute(sql`select details from audit_events where action = 'slack_connection_broken'`)).map((a) => a.details)).toEqual([{ state: "token_revoked", code: "invalid_auth" }]);
    fake.tokens.add("xoxb-fresh-0000000000-workspace-token");
    const view = await connectSlack(db, backend(), admin, { expectedRevision: (await getSlackConnection(db, admin)).revision, botToken: "xoxb-fresh-0000000000-workspace-token" });
    expect(view).toMatchObject({ state: "active", held: 0, waiting: 2 });
    await drain();
    expect(fake.messagesIn(CHANNEL).filter((m) => m.threadTs).map(sectionOf)).toEqual(["*Sam Lee*\ntwo", "*Sam Lee*\nthree"]);
    expect((await db.execute(sql`select action from audit_events where action in ('slack_credentials_replaced', 'slack_connection_restored') order by created_at`)).map((a) => a.action)).toEqual(["slack_credentials_replaced", "slack_connection_restored"]);
  });

  it("disconnect cancels what waits and wipes the credentials and accepted events; reconnecting the same workspace continues the thread", async () => {
    await appInbox();
    const { token, conversationId } = await visitorWrites("Sam Lee", "one");
    await deliver();
    await sendEvent(fake.echoOf(parents()[0]!));
    await sendVisitorMessage(db, token, { body: "two", requestId: randomUUID() });
    const before = await getSlackConnection(db, admin);
    const view = await disconnectSlack(db, admin, before.revision, "settings");
    expect(view).toMatchObject({ state: "not_connected", botToken: { set: false }, signingSecret: { set: false } });
    expect((await deliveries()).map((d) => [d.state, d.last_error])).toEqual([["sent", null], ["cancelled", "disconnected"]]);
    expect(await db.execute(sql`select bot_token_box, signing_secret_box, state from slack_connections`)).toEqual([{ bot_token_box: null, signing_secret_box: null, state: "disconnected" }]);
    expect(await db.execute(sql`select 1 from slack_inbound`)).toEqual([]);
    expect(await db.execute(sql`select 1 from slack_threads`)).toHaveLength(1);
    // Disconnected, nothing new is written, and nothing posts.
    await sendVisitorMessage(db, token, { body: "three", requestId: randomUUID() });
    expect(await deliveries()).toHaveLength(2);
    expect((await sendEvent({ type: "url_verification", challenge: "x" })).status).toBe(401);
    await connect();
    await sendVisitorMessage(db, token, { body: "four", requestId: randomUUID() });
    await drain();
    expect(parents()).toHaveLength(1);
    expect(fake.messagesIn(CHANNEL).filter((m) => m.threadTs === parents()[0]!.ts).map(sectionOf)).toEqual(["*Sam Lee*\nfour"]);
    expect(conversationId).toBeTruthy();
  });

});

describe("a webhook inbox is unchanged by slice 2", () => {
  it("switching a webhook inbox to the app keeps no URL and cancels the webhook's queue; back to off cancels the thread's", async () => {
    await connect();
    const current = await getSlackInboxSettings(db, admin, INBOX);
    await setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: current.revision, delivery: "webhook", webhookUrl: fake.webhookUrl() });
    await visitorWrites();
    const view = await appInbox({}, false);
    expect(view).toMatchObject({ delivery: "app", webhookUrl: { set: false } });
    expect((await db.execute(sql`select state, last_error from slack_deliveries where target = 'webhook'`))).toEqual([{ state: "cancelled", last_error: "delivery_off" }]);
    await visitorWrites("Ria Lee", "app now");
    expect((await deliveries()).map((d) => d.state)).toEqual(["pending"]);
    const again = await getSlackInboxSettings(db, admin, INBOX);
    await setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: again.revision, delivery: "off" });
    expect((await deliveries()).map((d) => [d.state, d.last_error])).toEqual([["cancelled", "delivery_off"]]);
  });

  it("an app inbox needs a connected app and a channel, each refused in a sentence", async () => {
    await expect(setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, delivery: "app", channel: CHANNEL_LINK })).rejects.toMatchObject({ message: expect.stringMatching(/Connect a Slack app/) });
    await connect();
    await expect(setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, delivery: "app" })).rejects.toMatchObject({ message: expect.stringMatching(/channel's link/) });
    await expect(setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, delivery: "app", channel: "https://fake.slack.com/archives/D0DIRECT" })).rejects.toMatchObject({ message: expect.stringMatching(/direct message/) });
    await expect(setSlackInboxSettings(db, member, { inboxId: INBOX, expectedRevision: 0, delivery: "app", channel: CHANNEL_LINK })).rejects.toMatchObject({ status: 403 });
    const view = await setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, delivery: "app", channel: CHANNEL_LINK, channelLabel: "#culpeo-website" });
    expect(view).toMatchObject({ channel: { id: CHANNEL, url: CHANNEL_LINK, label: "culpeo-website", state: "unchecked" }, openThreadsFor: "needs_people" });
    const audit = await db.execute(sql`select details from audit_events where action = 'slack_inbox_settings_changed'`);
    expect((audit[0]!.details as { fields: string[] }).fields.sort()).toEqual(["channel", "channelLabel", "delivery"]);
  });
});

describe("the sweeps", () => {
  it("an expired claim on a parent goes back as uncertain and waits for its echo; accepted events are deleted after 7 days", async () => {
    await connect();
    await appInbox();
    await visitorWrites();
    await db.execute(sql`update slack_deliveries set state = 'sending', locked_by = 'gone', locked_at = clock_timestamp() - interval '2 minutes' where kind = 'thread_open'`);
    await sweepSlackDeliveries(db);
    const [row] = await deliveries();
    expect(row).toMatchObject({ state: "failed", last_error: "ambiguous" });
    expect(Number(row!.due_in)).toBeGreaterThan(100);
    await db.execute(sql`insert into slack_inbound (id, connection_id, dedupe_key, kind, body, state, received_at)
      select ${randomUUID()}, id, 'Ev0OLD', 'echo', '{}'::jsonb, 'done', now() - interval '8 days' from slack_connections`);
    await sweepSlackDeliveries(db);
    expect(await db.execute(sql`select 1 from slack_inbound`)).toEqual([]);
  });
});

describe("before any Slack app is connected", () => {
  it("on an http:// instance the not-connected card starts on Socket Mode, and the HTTPS app's refusal names the Socket Mode app", async () => {
    vi.stubEnv("BASE_URL", "http://localhost:3024");
    vi.resetModules();
    const { getSlackConnection: viewOnHttp, slackManifestFor } = await import("@/lib/slack/connection");
    expect(await viewOnHttp(db, admin)).toMatchObject({ state: "not_connected", httpsAvailable: false, transport: "socket" });
    await expect(slackManifestFor(db, admin, { variant: "app" })).rejects.toThrow("Create the Socket Mode app instead");
    expect((await slackManifestFor(db, admin, { variant: "socket" })).manifest).toMatchObject({ settings: { socket_mode_enabled: true } });
    // Slack refuses a bot scope without a bot user ("Oauth requires bot_user"), the webhook app's too.
    expect((await slackManifestFor(db, admin, { variant: "notifications" })).manifest).toMatchObject({ features: { bot_user: { display_name: "Culpeo Agent" } }, oauth_config: { scopes: { bot: ["incoming-webhook"] } } });
    vi.unstubAllEnvs();
    vi.resetModules();
    const { getSlackConnection: viewOnHttps } = await import("@/lib/slack/connection");
    expect(await viewOnHttps(db, admin)).toMatchObject({ state: "not_connected", httpsAvailable: true, transport: "http" });
  });
});
