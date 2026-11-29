import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompletionRequest, LlmClient } from "@codefox/shared/ai";
import { ASSISTANCE_CORPUS_VERSION, recordEvaluation } from "@/lib/ai/evaluations";
import { setAiPolicy } from "@/lib/ai/policy";
import { processNextAiRun } from "@/lib/ai/worker";
import { SLACK_TEXT_WITHHELD } from "@/lib/ai/withheld";
import { importKnowledge, publishKnowledge } from "@/lib/knowledge/service";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants } from "@/lib/db/schema";
import { getConversation, updateConversation } from "@/lib/domain/staff";
import { getVisitorConversation, sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { connectSlack, getSlackConnection } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";
import { forgetSlackProfiles } from "@/lib/slack/identity";
import { processSlackInbound } from "@/lib/slack/inbound";
import { processSlackDeliveries } from "@/lib/slack/outbox";
import { checkSlackChannel, getSlackInboxSettings, setSlackInboxSettings } from "@/lib/slack/settings";
import { POST as eventsPost } from "@/app/api/slack/events/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { FAKE_SIGNING_SECRET, FAKE_TOKEN, signedSlackRequest, startFakeSlack, type FakeMessage, type FakeSlack } from "./fakes/slack";

/**
 * Slice 3: a message typed in a Slack thread reaching the visitor it was written for.
 *
 * This is the first time anything from outside Culpeo writes into a conversation, so the tests that matter most are
 * the ones about what must NOT happen: a reply from somebody with no account, a reply to a conversation somebody
 * else holds, a reply relayed twice because Slack retried, and — the §9.4 rule — Slack text reaching a model.
 */

const INBOX = "00000000-0000-4000-8000-000000000001";
const CHANNEL = "C0WEBSITE";
const CHANNEL_LINK = `https://fake.slack.com/archives/${CHANNEL}`;
const EVENTS = "https://chat.example.test/api/slack/events";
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
  // Ana's Slack account, matched on her Culpeo address.
  fake.member(SLACK_USER, { email: "admin@example.test", name: "Ana Ruiz" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const backend = () => directBackend(fake.fetch);

async function connect() {
  const current = await getSlackConnection(db, admin);
  return connectSlack(db, backend(), admin, { expectedRevision: current.revision, botToken: FAKE_TOKEN, signingSecret: FAKE_SIGNING_SECRET });
}

async function appInbox(extra: Partial<Parameters<typeof setSlackInboxSettings>[2]> = {}) {
  const current = await getSlackInboxSettings(db, admin, INBOX);
  await setSlackInboxSettings(db, admin, {
    inboxId: INBOX, expectedRevision: current.revision, delivery: "app", channel: CHANNEL_LINK,
    openThreadsFor: "every_conversation", threadReplies: "visitor", ...extra,
  });
  await checkSlackChannel(db, backend(), admin, INBOX);
  await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
}

async function drain(passes = 20) {
  for (let i = 0; i < passes; i++) {
    await db.execute(sql`update slack_pacing set next_post_at = '-infinity'`);
    await db.execute(sql`update slack_deliveries set next_attempt_at = clock_timestamp() where state in ('pending', 'failed')`);
    if (!(await processSlackDeliveries(db, backend(), { worker: "worker-a" }))) break;
  }
}

/** A conversation with a thread open in Slack, and the thread's ts. */
async function threaded(body = "Can we get a quote?") {
  const session = await startVisitorSession(db, { inboxSlug: "general", name: "Sam Lee" });
  const view = await sendVisitorMessage(db, session.token, { body, requestId: randomUUID() });
  await drain();
  const rows = await db.execute(sql`select thread_ts from slack_threads where conversation_id = ${view.id!}`);
  return { token: session.token, conversationId: view.id!, threadTs: String(rows[0]!.thread_ts) };
}

let ts = 1_900_000_000;
function threadReply(threadTs: string, text: string, options: { user?: string; files?: boolean; at?: string; eventId?: string } = {}) {
  return {
    type: "event_callback",
    team_id: fake.team.id,
    event_id: options.eventId ?? `Ev${++ts}`,
    event: {
      type: "message",
      channel: CHANNEL,
      user: options.user ?? SLACK_USER,
      ts: options.at ?? `${++ts}.000100`,
      thread_ts: threadTs,
      text,
      ...(options.files ? { files: [{ id: "F1", name: "invoice.pdf" }] } : {}),
    },
  };
}

const send = (envelope: Record<string, unknown>) => eventsPost(signedSlackRequest(EVENTS, JSON.stringify(envelope)));

/** Accept, process and deliver whatever the processing produced. */
async function run(envelope: Record<string, unknown>) {
  const response = await send(envelope);
  await processSlackInbound(db, backend());
  await drain();
  return response;
}

async function messages(conversationId: string) {
  return (await db.execute(sql`
    select kind, body, author_name, source from messages where conversation_id = ${conversationId} order by created_at, id`)) as unknown as
    { kind: string; body: string; author_name: string; source: string }[];
}

const sectionOf = (m: FakeMessage) => m.blocks[0]?.text?.text ?? m.blocks[0]?.elements?.[0]?.text ?? "";
const noticesIn = () => fake.messagesIn(CHANNEL).filter((m) => sectionOf(m).includes("<@U0ANA>")).map(sectionOf);

describe("a reply typed in the thread", () => {
  it("reaches the visitor once, as the linked Culpeo member, and is labelled as coming from Slack", async () => {
    await connect();
    await appInbox();
    const { token, conversationId, threadTs } = await threaded();

    expect((await run(threadReply(threadTs, "Monday, promise."))).status).toBe(200);

    const rows = await messages(conversationId);
    expect(rows.filter((m) => m.kind === "outgoing")).toEqual([
      { kind: "outgoing", body: "Monday, promise.", author_name: "Ana Ruiz", source: "slack" },
    ]);
    // The visitor sees it in their own chat, like any staff reply.
    const seen = await getVisitorConversation(db, token);
    expect(seen.messages.some((m) => m.body === "Monday, promise.")).toBe(true);
    // And the link is recorded, once, with an audit row naming who it is.
    expect(await db.execute(sql`select slack_user_id, email from slack_user_links`)).toEqual([
      { slack_user_id: SLACK_USER, email: "admin@example.test" },
    ]);
    const audit = await db.execute(sql`select action from audit_events where conversation_id = ${conversationId} order by created_at`);
    expect(audit.map((a) => a.action)).toContain("slack_user_linked");
    expect(audit.map((a) => a.action)).toContain("slack_reply_relayed");
  });

  it("relays once when Slack retries the same event three times", async () => {
    await connect();
    await appInbox();
    const { conversationId, threadTs } = await threaded();
    const envelope = threadReply(threadTs, "Monday, promise.", { eventId: "EvRETRY", at: "1900000500.000100" });

    for (let i = 0; i < 3; i++) await run(envelope);

    expect((await messages(conversationId)).filter((m) => m.kind === "outgoing")).toHaveLength(1);
  });

  it("keeps a note: message internal, and a mention a note whatever the prefix says", async () => {
    await connect();
    await appInbox();
    const { conversationId, threadTs } = await threaded();

    await run(threadReply(threadTs, "note: chased the warehouse"));
    await run(threadReply(threadTs, "reply: <@U0BEN> can you check this?"));

    const rows = await messages(conversationId);
    expect(rows.filter((m) => m.kind === "note").map((m) => m.body)).toEqual([
      "chased the warehouse",
      "@U0BEN can you check this?",
    ]);
    expect(rows.filter((m) => m.kind === "outgoing")).toHaveLength(0);
    // The one the author did not ask for is explained; the `note:` one needs no notice.
    expect(noticesIn().filter((n) => n.includes("mentions somebody"))).toHaveLength(1);
  });
});

describe("what never reaches the visitor", () => {
  it("refuses a Slack member with no Culpeo account, stores nothing, and says so in the thread", async () => {
    await connect();
    await appInbox();
    const { conversationId, threadTs } = await threaded();
    fake.member("U0STRANGER", { email: "nobody@example.test", name: "Stranger" });

    await run(threadReply(threadTs, "I'll handle this", { user: "U0STRANGER" }));

    expect((await messages(conversationId)).filter((m) => m.kind !== "incoming")).toHaveLength(0);
    const audit = await db.execute(sql`select action, details from audit_events where action = 'slack_relay_refused'`);
    expect(audit).toHaveLength(1);
    // The refusal records the reason and who, never the text.
    expect(JSON.stringify(audit[0]!.details)).not.toContain("I'll handle this");
    expect(fake.messagesIn(CHANNEL).map(sectionOf).join("\n")).toMatch(/isn't linked to an active Culpeo account/);
  });

  it("refuses a Slack Connect guest from another workspace", async () => {
    await connect();
    await appInbox();
    const { conversationId, threadTs } = await threaded();
    fake.member("U0GUEST", { email: "guest@other.test", name: "Guest", teamId: "T0OTHERTEAM" });

    await run(threadReply(threadTs, "we can do that", { user: "U0GUEST" }));

    expect((await messages(conversationId)).filter((m) => m.kind !== "incoming")).toHaveLength(0);
    expect(fake.messagesIn(CHANNEL).map(sectionOf).join("\n")).toMatch(/Only members of this workspace/);
  });

  it("refuses a reply to a conversation somebody else holds, and names them", async () => {
    await connect();
    await appInbox();
    const { conversationId, threadTs } = await threaded();
    // Ben takes it; Ana then answers from Slack.
    const current = await getConversation(db, admin, conversationId);
    await updateConversation(db, admin, conversationId, { expectedVersion: current.version, assigneeId: member.id });
    await drain();

    await run(threadReply(threadTs, "Monday, promise."));

    expect((await messages(conversationId)).filter((m) => m.kind === "outgoing")).toHaveLength(0);
    expect(fake.messagesIn(CHANNEL).map(sectionOf).join("\n")).toMatch(/Ben Member is handling this conversation/);
  });

  it("refuses a message carrying a file, text included", async () => {
    await connect();
    await appInbox();
    const { conversationId, threadTs } = await threaded();

    await run(threadReply(threadTs, "here is the invoice", { files: true }));

    expect((await messages(conversationId)).filter((m) => m.kind !== "incoming")).toHaveLength(0);
    expect(fake.messagesIn(CHANNEL).map(sectionOf).join("\n")).toMatch(/Files can't be sent from Slack/);
  });

  it("refuses every reply while the inbox has replying turned off — the default", async () => {
    await connect();
    await appInbox({ threadReplies: "off" });
    const { conversationId, threadTs } = await threaded();

    await run(threadReply(threadTs, "Monday, promise."));

    expect((await messages(conversationId)).filter((m) => m.kind !== "incoming")).toHaveLength(0);
    expect(fake.messagesIn(CHANNEL).map(sectionOf).join("\n")).toMatch(/Replying from Slack is turned off/);
  });

  it("ignores chatter in the channel that is not in a Culpeo thread", async () => {
    await connect();
    await appInbox();
    await threaded();

    await run({ type: "event_callback", team_id: fake.team.id, event_id: "EvCHAT", event: { type: "message", channel: CHANNEL, user: SLACK_USER, ts: "1900009999.000100", text: "standup in five" } });

    expect(await db.execute(sql`select 1 from slack_inbound where kind <> 'echo'`)).toEqual([]);
  });
});

describe("a reply that arrived while Slack was broken", () => {
  /**
   * The regression this pins: the reply was recorded `ignored`, which is out of the worker's `pending` queue for
   * good, so a message a staff member typed to a customer was lost in silence the moment the app's token stopped
   * working. It is now `failed` — out of the queue, because a row that cannot be processed must not be re-read
   * every turn — and the credentials that fix the connection put it back.
   */
  it("is relayed once the token is replaced, rather than being dropped while it could not be processed", async () => {
    await connect();
    await appInbox();
    const { token: visitorToken, conversationId, threadTs } = await threaded();
    // Slack stops taking the app's posts: the next delivery holds the whole connection (slice 2's rule).
    fake.reply("chat.postMessage", { status: 200, body: JSON.stringify({ ok: false, error: "token_revoked" }) });
    await sendVisitorMessage(db, visitorToken, { body: "Any news?", requestId: randomUUID() });
    await drain();
    expect((await getSlackConnection(db, admin)).state).toBe("token_revoked");

    // Ana answers in the thread anyway. Nothing can be resolved or posted, so the row waits instead of relaying.
    await run(threadReply(threadTs, "Monday, promise."));
    expect(await db.execute(sql`select state, outcome from slack_inbound where kind = 'reply'`)).toEqual([
      { state: "failed", outcome: "no_connection" },
    ]);
    expect((await messages(conversationId)).filter((m) => m.kind === "outgoing")).toHaveLength(0);

    // A working token is pasted. The reply goes to the visitor on the worker's next turn.
    const current = await getSlackConnection(db, admin);
    await connectSlack(db, backend(), admin, { expectedRevision: current.revision, botToken: FAKE_TOKEN, signingSecret: FAKE_SIGNING_SECRET });
    await processSlackInbound(db, backend());
    await drain();

    expect((await messages(conversationId)).filter((m) => m.kind === "outgoing").map((m) => m.body)).toEqual(["Monday, promise."]);
    expect(await db.execute(sql`select state, outcome from slack_inbound where kind = 'reply'`)).toEqual([{ state: "done", outcome: "relayed" }]);
    const seen = await getVisitorConversation(db, visitorToken);
    expect(seen.messages.filter((m) => m.body === "Monday, promise.")).toHaveLength(1);
  });
});

describe("§9.4 — Slack text never reaches a model", () => {
  /**
   * The spec's proof: relay a sentinel from Slack, then build every prompt the product can for that conversation
   * through a client that records what it was asked, and assert the sentinel is in none of them.
   *
   * Both model-facing queries are exercised — the retrieval rewrite (which reads `incoming` and `outgoing`, and so
   * would see a relayed reply) and the reply prompt itself. The summary prompt reads the same select, so the one
   * `case` expression in `lib/ai/withheld.ts` is what covers all three.
   */
  it("withholds a relayed reply's text from every prompt built for that conversation", async () => {
    Object.assign(process.env, { CODEFOX_AUTH_ORIGIN: "https://admin.fixture.test", CODEFOX_AUTH_FEED_SECRET: "f".repeat(40) });
    const source = await importKnowledge(db, admin, {
      inboxId: INBOX, title: "SSO", audience: "external", filename: "sso.txt", mediaType: "text/plain",
      bytes: Buffer.from("Single sign-on is supported on the business plan."),
    });
    await publishKnowledge(db, admin, {
      versionId: source.versions[0]!.id, expectedRevision: source.revision,
      effectiveFrom: new Date(Date.now() - 1000).toISOString(), supersedesVersionId: null, effectiveUntil: null,
    });
    await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    await setAiPolicy(db, admin, { inboxId: INBOX, mode: "auto", expectedRevision: 0, acknowledged: true });

    await connect();
    await appInbox();
    const { token, conversationId, threadTs } = await threaded("Do you support SSO?");

    const SENTINEL = "ZZQQ-sentinel-never-to-a-model-7731";
    await run(threadReply(threadTs, SENTINEL));
    expect((await messages(conversationId)).some((m) => m.body === SENTINEL)).toBe(true);

    // Hand it back to the agent, so the next visitor message queues an agent run that reads the history.
    await db.execute(sql`update conversations set handled_by = 'agent', assignee_id = null, status = 'open' where id = ${conversationId}`);

    const asked: string[] = [];
    const spy = {
      configured: true,
      provider: "admin",
      complete: vi.fn(async (request: CompletionRequest) => {
        asked.push(JSON.stringify(request));
        return { text: JSON.stringify({ queries: ["sso"] }), provider: "admin", model: "fixture", latencyMs: 1 };
      }),
      completeDetailed: vi.fn(async (request: CompletionRequest) => {
        asked.push(JSON.stringify(request));
        return {
          text: JSON.stringify({ decision: "needs_review", body: "", evidence: [], reason: "missing_evidence" }),
          provider: "admin", model: "fixture", latencyMs: 1,
          usage: { inputTokens: 20, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }, evaluated: true,
        };
      }),
    } as unknown as LlmClient;

    await sendVisitorMessage(db, token, { body: "Still waiting — SSO?", requestId: randomUUID() });
    for (let i = 0; i < 4; i++) await processNextAiRun(db, spy);

    expect(asked.length).toBeGreaterThan(0);
    for (const request of asked) expect(request).not.toContain(SENTINEL);
    // The agent is told a person answered, rather than the row vanishing and the visitor looking ignored.
    expect(asked.join("\n")).toContain(SLACK_TEXT_WITHHELD);
  });
});
