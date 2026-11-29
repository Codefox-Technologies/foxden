import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ASSISTANCE_CORPUS_VERSION, recordEvaluation } from "@/lib/ai/evaluations";
import { getAiPolicy, setAiPolicy } from "@/lib/ai/policy";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants } from "@/lib/db/schema";
import { getConversation } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { connectSlack, getSlackConnection } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";
import { forgetSlackProfiles } from "@/lib/slack/identity";
import { processSlackInbound } from "@/lib/slack/inbound";
import { processSlackDeliveries } from "@/lib/slack/outbox";
import { checkSlackChannel, getSlackInboxSettings, setSlackInboxSettings } from "@/lib/slack/settings";
import { POST as interactivityPost } from "@/app/api/slack/interactivity/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { FAKE_SIGNING_SECRET, FAKE_TOKEN, signedSlackRequest, startFakeSlack, type FakeMessage, type FakeSlack } from "./fakes/slack";

/**
 * Slice 4: the card's buttons, pressed.
 *
 * Each button reaches the same domain function the inbox calls, as the Culpeo account the Slack member resolves to,
 * so the tests that matter are the ones about who is allowed to press (a member without the inbox is refused and
 * changes nothing; a payload naming another conversation is not kept at all) and about a card being older than the
 * conversation it draws (a second press of Resolve, a Return to agent in an inbox that has no agent).
 */

const INBOX = "00000000-0000-4000-8000-000000000001";
const CHANNEL = "C0WEBSITE";
const CHANNEL_LINK = `https://fake.slack.com/archives/${CHANNEL}`;
const INTERACTIVITY = "https://chat.example.test/api/slack/interactivity";
const SLACK_USER = "U0ANA";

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
  forgetSlackProfiles();
  fake.channel(CHANNEL, { name: "culpeo-website" });
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Ana Ruiz", role: "admin" });
  member = await provisionUser(db, { email: "member@example.test", password: "member-password-12", name: "Ben Member", role: "member" });
  await db.insert(inboxGrants).values({ inboxId: INBOX, userId: member.id });
  fake.member(SLACK_USER, { email: "admin@example.test", name: "Ana Ruiz" });
});
afterEach(() => {
  // Auto mode reads the provider from the environment on every call, so a test that turned it on turns it off.
  for (const key of ["CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"]) delete process.env[key];
});

const backend = () => directBackend(fake.fetch);

async function connect() {
  const current = await getSlackConnection(db, admin);
  return connectSlack(db, backend(), admin, { expectedRevision: current.revision, botToken: FAKE_TOKEN, signingSecret: FAKE_SIGNING_SECRET });
}

/** An inbox threading into the channel. Replying from Slack stays off: a button is not a reply. */
async function appInbox() {
  const current = await getSlackInboxSettings(db, admin, INBOX);
  await setSlackInboxSettings(db, admin, {
    inboxId: INBOX, expectedRevision: current.revision, delivery: "app", channel: CHANNEL_LINK, openThreadsFor: "every_conversation",
  });
  await checkSlackChannel(db, backend(), admin, INBOX);
  await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
}

/** An inbox whose agent answers, with its evaluation gate passing: the only state Return to agent is drawn in. */
async function autoMode() {
  Object.assign(process.env, { CODEFOX_AUTH_ORIGIN: "https://admin.fixture.test", CODEFOX_AUTH_FEED_SECRET: "f".repeat(40) });
  await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
  await setAiPolicy(db, admin, { inboxId: INBOX, mode: "auto", expectedRevision: 0, acknowledged: true });
}

async function drain(passes = 20) {
  for (let i = 0; i < passes; i++) {
    await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
    await db.execute(sql`update slack_deliveries set next_attempt_at = clock_timestamp() where state in ('pending', 'failed')`);
    if (!(await processSlackDeliveries(db, backend(), { worker: "worker-a" }))) break;
  }
}

/** A conversation with its card posted in Slack, and the card's ts. */
async function carded(body = "Can we get a quote?") {
  const session = await startVisitorSession(db, { inboxSlug: "general", name: "Sam Lee" });
  const view = await sendVisitorMessage(db, session.token, { body, requestId: randomUUID() });
  await drain();
  const rows = await db.execute(sql`select thread_ts from slack_threads where conversation_id = ${view.id!}`);
  return { conversationId: view.id!, cardTs: String(rows[0]!.thread_ts) };
}

let presses = 1_900_000_000;
function clickBody(action: string, input: { conversationId: string; cardTs: string; user?: string; responseUrl?: string | null; threadTs?: string }): string {
  const payload = {
    type: "block_actions",
    team: { id: fake.team.id },
    user: { id: input.user ?? SLACK_USER },
    container: { type: "message", message_ts: input.cardTs, channel_id: CHANNEL },
    channel: { id: CHANNEL, name: "culpeo-website" },
    message: { ts: input.cardTs, ...(input.threadTs ? { thread_ts: input.threadTs } : {}) },
    ...(input.responseUrl === null ? {} : { response_url: input.responseUrl ?? fake.responseUrl("answers") }),
    actions: [{ type: "button", action_id: `culpeo.${action}`, block_id: "cf:x", value: input.conversationId, action_ts: `${++presses}.000100` }],
  };
  return `payload=${encodeURIComponent(JSON.stringify(payload))}`;
}

/** Press a button, then let the worker apply it and post whatever it produced. */
async function click(action: string, input: Parameters<typeof clickBody>[1]) {
  const response = await interactivityPost(signedSlackRequest(INTERACTIVITY, clickBody(action, input), { contentType: "application/x-www-form-urlencoded" }));
  await processSlackInbound(db, backend());
  await drain();
  return response;
}

async function conversationRow(id: string) {
  const rows = await db.execute(sql`select status, handled_by, assignee_id from conversations where id = ${id}`);
  return rows[0] as { status: string; handled_by: string; assignee_id: string | null };
}

const card = (ts: string): FakeMessage => fake.messagesIn(CHANNEL).find((message) => message.ts === ts)!;
const buttonsOn = (message: FakeMessage): string[] =>
  (message.blocks.find((block) => block.type === "actions")?.elements ?? []).map((element) => (element as unknown as { action_id: string }).action_id);
const answers = () => fake.responses.map((response) => String(response.body.text));

describe("a button pressed on the card", () => {
  it("Resolve resolves it once: a second press tells the person who pressed it, and writes nothing", async () => {
    await connect();
    await appInbox();
    const { conversationId, cardTs } = await carded();

    await click("resolve", { conversationId, cardTs });
    expect(await conversationRow(conversationId)).toMatchObject({ status: "resolved" });
    const versionAfterFirst = (await getConversation(db, admin, conversationId)).version;

    await click("resolve", { conversationId, cardTs });

    expect((await getConversation(db, admin, conversationId)).version).toBe(versionAfterFirst);
    expect(answers()).toEqual(["This conversation is already resolved."]);
    // One applied press, one refused: the second wrote no audit row of its own.
    expect(await db.execute(sql`select outcome from slack_inbound where kind = 'click' order by received_at`)).toEqual([
      { outcome: "resolve" }, { outcome: "resolved" },
    ]);
    expect(await db.execute(sql`select count(*)::int as n from audit_events where action = 'slack_action'`)).toEqual([{ n: 1 }]);
  });
});

describe("who may press a button", () => {
  it("refuses a Slack member whose Culpeo account cannot see this inbox, says so only to them, and changes nothing", async () => {
    await connect();
    await appInbox();
    const { conversationId, cardTs } = await carded();
    // A real, active Culpeo member — with no grant on this inbox.
    await provisionUser(db, { email: "outsider@example.test", password: "outsider-password-12", name: "Cal Outsider", role: "member" });
    fake.member("U0CAL", { email: "outsider@example.test", name: "Cal Outsider" });

    await click("resolve", { conversationId, cardTs, user: "U0CAL" });

    expect(await conversationRow(conversationId)).toMatchObject({ status: "open", assignee_id: null });
    expect(answers()).toEqual(["You need a Culpeo account with access to the General inbox to do that. Ask a Culpeo manager to add you with the email address your Slack account uses."]);
    // Ephemeral: the channel never saw it, and the refusal is audited with ids and a reason only.
    expect(fake.messagesIn(CHANNEL).map((message) => JSON.stringify(message)).join("\n")).not.toContain("Cal");
    const audit = await db.execute(sql`select details from audit_events where action = 'slack_relay_refused'`);
    expect(audit).toEqual([{ details: { reason: "no_account", slackUserId: "U0CAL", ts: cardTs, click: "resolve" } }]);
  });

  it("refuses a Slack Connect guest from another workspace, who can see the channel but is in no Culpeo account", async () => {
    await connect();
    await appInbox();
    const { conversationId, cardTs } = await carded();
    fake.member("U0GUEST", { email: "admin@example.test", name: "Not Ana", teamId: "T0OTHERTEAM" });

    await click("resolve", { conversationId, cardTs, user: "U0GUEST" });

    expect(await conversationRow(conversationId)).toMatchObject({ status: "open" });
    expect(answers()).toEqual(["Only members of this workspace can use these buttons."]);
  });

  it("keeps nothing from a press whose value names a conversation the card it was pressed on is not for", async () => {
    await connect();
    await appInbox();
    const mine = await carded("Can we get a quote?");
    const other = await carded("Different visitor, different thread");

    // A signed payload (so: from Slack) pressing Resolve on one card while naming the other conversation.
    const response = await interactivityPost(signedSlackRequest(
      INTERACTIVITY,
      clickBody("resolve", { conversationId: other.conversationId, cardTs: mine.cardTs }),
      { contentType: "application/x-www-form-urlencoded" },
    ));
    await processSlackInbound(db, backend());
    await drain();

    expect(response.status).toBe(200);
    expect(await db.execute(sql`select 1 from slack_inbound where kind = 'click'`)).toEqual([]);
    expect(await conversationRow(mine.conversationId)).toMatchObject({ status: "open" });
    expect(await conversationRow(other.conversationId)).toMatchObject({ status: "open" });
    // Nobody legitimate did this, so nobody is answered.
    expect(answers()).toEqual([]);
  });

  it("acknowledges Open in Culpeo and keeps nothing: it is a link, and Slack opened it already", async () => {
    await connect();
    await appInbox();
    const { conversationId, cardTs } = await carded();

    expect((await click("open", { conversationId, cardTs })).status).toBe(200);

    expect(await db.execute(sql`select 1 from slack_inbound where kind = 'click'`)).toEqual([]);
    expect(answers()).toEqual([]);
  });
});

describe("Return to agent outside an active auto inbox", () => {
  /**
   * Leaving auto mode is not a conversation change, so nothing repaints the cards already in the channel: they go
   * on offering Return to agent until something about their conversation moves. That is the state this button is
   * most likely to be pressed in by mistake, and it is the whole reason a click is checked against the
   * conversation rather than trusted from the card.
   */
  it("is refused on a card drawn while the agent was still answering, and gone from the card once it is", async () => {
    await connect();
    await autoMode();
    await appInbox();
    const { conversationId, cardTs } = await carded();
    await click("take_over", { conversationId, cardTs });
    expect(buttonsOn(card(cardTs))).toContain("culpeo.return_to_agent");

    // An administrator leaves auto mode (a lapsed evaluation gate closes the same door): there is no agent to hand
    // it back to any more, and the card in the channel does not know that yet.
    const policy = await getAiPolicy(db, admin, INBOX);
    await setAiPolicy(db, admin, { inboxId: INBOX, mode: "draft", expectedRevision: policy.revision });
    expect(buttonsOn(card(cardTs))).toContain("culpeo.return_to_agent");

    await click("return_to_agent", { conversationId, cardTs });

    expect(await conversationRow(conversationId)).toMatchObject({ handled_by: "people", assignee_id: admin.id });
    expect(answers()).toEqual(["There is no agent to return this to: this inbox isn't answering automatically."]);
    // The refusal refreshed the card, which is now drawn from an inbox with no agent.
    expect(buttonsOn(card(cardTs))).toEqual(["culpeo.assign_me", "culpeo.resolve", "culpeo.open"]);
  });
});
