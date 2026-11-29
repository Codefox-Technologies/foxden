import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompletionRequest, LlmClient } from "@codefox/shared/ai";
import { setAiPolicy } from "@/lib/ai/policy";
import { SLACK_TEXT_WITHHELD } from "@/lib/ai/withheld";
import { processNextAiRun } from "@/lib/ai/worker";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants } from "@/lib/db/schema";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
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
 * Slice 5: the summary content level.
 *
 * Between full text and metadata, a channel sees the agent's own internal summary instead of what the visitor
 * wrote. The run that writes it has no actor and is never dispatched, so the tests that matter are: that a visitor
 * never hears from it, that the card falls back on its own when there is no summary to show (budget spent,
 * assistance gone), and that §9.4 holds through the new prompt path — Slack text must not reach the model that
 * writes a summary either.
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
  Object.assign(process.env, { CODEFOX_AUTH_ORIGIN: "https://admin.fixture.test", CODEFOX_AUTH_FEED_SECRET: "f".repeat(40) });
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Ana Ruiz", role: "admin" });
  fake.member(SLACK_USER, { email: "admin@example.test", name: "Ana Ruiz" });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ["CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"]) delete process.env[key];
});

const backend = () => directBackend(fake.fetch);

async function connect() {
  const current = await getSlackConnection(db, admin);
  return connectSlack(db, backend(), admin, { expectedRevision: current.revision, botToken: FAKE_TOKEN, signingSecret: FAKE_SIGNING_SECRET });
}

/** Assistance on (draft is enough: a summary is not a reply), and the inbox threading at the summary level. */
async function summaryInbox(extra: Partial<Parameters<typeof setSlackInboxSettings>[2]> = {}) {
  await setAiPolicy(db, admin, { inboxId: INBOX, mode: "draft", expectedRevision: 0 });
  const current = await getSlackInboxSettings(db, admin, INBOX);
  await setSlackInboxSettings(db, admin, {
    inboxId: INBOX, expectedRevision: current.revision, delivery: "app", channel: CHANNEL_LINK,
    openThreadsFor: "every_conversation", content: "summary", ...extra,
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

async function conversationWithCard(body = "Can we get a quote for 40 seats with SSO?") {
  const session = await startVisitorSession(db, { inboxSlug: "general", name: "Sam Lee" });
  const view = await sendVisitorMessage(db, session.token, { body, requestId: randomUUID() });
  await drain();
  const rows = await db.execute(sql`select thread_ts from slack_threads where conversation_id = ${view.id!}`);
  return { token: session.token, conversationId: view.id!, cardTs: String(rows[0]!.thread_ts) };
}

const card = (ts: string): FakeMessage => fake.messagesIn(CHANNEL).find((message) => message.ts === ts)!;
const sectionOf = (message: FakeMessage) => message.blocks[0]?.text?.text ?? "";
const contextLines = (message: FakeMessage) => message.blocks.filter((b) => b.type === "context").map((b) => b.elements?.[0]?.text ?? "");

/** A model that writes a summary, recording every request it was given. */
function summaryClient(asked: string[], body = "Sam asked about 40 seats with SSO; nobody has answered yet."): LlmClient {
  return {
    configured: true,
    provider: "admin",
    complete: vi.fn(),
    completeDetailed: vi.fn(async (request: CompletionRequest) => {
      const serialized = JSON.stringify(request);
      asked.push(serialized);
      // The summary shape requires message ids from the prompt's own context.
      const ids = [...serialized.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g)].map((m) => m[0]);
      return {
        text: JSON.stringify({ body, messageIds: ids.slice(0, 1) }),
        provider: "admin", model: "fixture", latencyMs: 1,
        usage: { inputTokens: 20, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }, evaluated: true,
      };
    }),
  } as unknown as LlmClient;
}

describe("the summary level", () => {
  it("falls back to what a metadata card says when the inbox has spent its day's model budget", async () => {
    await connect();
    await summaryInbox();
    // One summary a day for this inbox. The first conversation takes it.
    await setAiPolicy(db, admin, { inboxId: INBOX, mode: "draft", expectedRevision: 1, autoDailyLimit: 1 });
    await conversationWithCard();
    const second = await conversationWithCard("A different visitor entirely");

    expect(await db.execute(sql`select count(*)::int as n from ai_runs`)).toEqual([{ n: 1 }]);
    // The second card is the metadata shape with the name: no summary, no promise of one.
    const lines = contextLines(card(second.cardTs));
    expect(lines.at(-1)).toMatch(/^Sam Lee wrote .* · 1 message$/);
    expect(lines.join("\n")).not.toContain("Summary");
  });

  it("falls back the same way when there is no AI provider at all, and refuses to be chosen without one", async () => {
    await connect();
    await summaryInbox();
    for (const key of ["CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"]) delete process.env[key];

    const { cardTs } = await conversationWithCard();

    expect(await db.execute(sql`select count(*)::int as n from ai_runs`)).toEqual([{ n: 0 }]);
    expect(contextLines(card(cardTs)).join("\n")).not.toContain("Summary");
    expect(sectionOf(card(cardTs))).toBe("*Sam Lee* needs a person");
    // And an administrator cannot choose the level while there is nothing to write a summary with.
    const current = await getSlackInboxSettings(db, admin, INBOX);
    await setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: current.revision, content: "metadata" });
    const back = await getSlackInboxSettings(db, admin, INBOX);
    await expect(setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: back.revision, content: "summary" }))
      .rejects.toMatchObject({ code: "invalid_slack_settings" });
  });

  it("is refused while this inbox's assistance is off, which is the operator saying the agent does not work here", async () => {
    const current = await getSlackInboxSettings(db, admin, INBOX);
    await expect(setSlackInboxSettings(db, admin, {
      inboxId: INBOX, expectedRevision: current.revision, delivery: "app", channel: CHANNEL_LINK, content: "summary",
    })).rejects.toMatchObject({ code: "invalid_slack_settings" });
  });
});

describe("§9.4 through the summary prompt", () => {
  /**
   * The summary prompt is a new path to a model, and §9.4 is enforced where the body is *selected*
   * (lib/ai/withheld.ts), not per prompt. This is the proof that the new path inherited it: a reply relayed from
   * Slack is in the conversation the summary reads, and the model is given the withheld line instead of its text.
   */
  it("gives the model the withheld line instead of a reply that came from Slack", async () => {
    await connect();
    await summaryInbox({ threadReplies: "visitor" });
    const { conversationId, cardTs } = await conversationWithCard();

    const SENTINEL = "ZZQQ-sentinel-never-to-a-model-7731";
    const envelope = {
      type: "event_callback", team_id: fake.team.id, event_id: "EvSUMMARY",
      event: { type: "message", channel: CHANNEL, user: SLACK_USER, ts: "1900000500.000100", thread_ts: cardTs, text: SENTINEL },
    };
    await eventsPost(signedSlackRequest(EVENTS, JSON.stringify(envelope)));
    await processSlackInbound(db, backend());
    await drain();
    expect(await db.execute(sql`select 1 from messages where conversation_id = ${conversationId} and source = 'slack'`)).toHaveLength(1);

    const asked: string[] = [];
    while (await processNextAiRun(db, summaryClient(asked))) { /* the queued summary, and any run the reply queued */ }

    expect(asked.length).toBeGreaterThan(0);
    for (const request of asked) expect(request).not.toContain(SENTINEL);
    expect(asked.join("\n")).toContain(SLACK_TEXT_WITHHELD);
  });
});
