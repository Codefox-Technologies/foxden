import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Meeting } from "@/lib/types";
import { createTestDatabase } from "./pg";

/**
 * POST /api/webhooks/bot under redelivery, against a real store.
 *
 * The bot-service's callbacks are at-least-once: its outbox retries any event
 * it never saw answered, including one the app finished after the bot's
 * timeout fired. So every event can arrive twice, and the one that costs most
 * twice is "done": it starts the extensions' final pass, the title and the
 * notes. Stop settles the row to "done" before the bot has drained and
 * reported, so the bot's own "done" still has to start that work. And a rejoin
 * hands the meeting to a fresh bot that numbers its chunks from zero again, so
 * ids carry the bot (bot-service callbacks.ts).
 */

const mocks = vi.hoisted(() => ({
  publish: vi.fn(),
  onMeetingFinished: vi.fn(),
  onTranscriptPersisted: vi.fn(),
  enqueueEnhance: vi.fn(),
  generateTitleAndRecap: vi.fn(),
  stopBot: vi.fn(),
  getSessionCtx: vi.fn(),
  afterTasks: [] as Promise<unknown>[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  // The real after() needs a request scope; here a task runs at once and the
  // test awaits it, so "what ran after the response" is observable.
  after: (task: () => unknown) => {
    mocks.afterTasks.push(Promise.resolve().then(task));
  },
}));
vi.mock("@/lib/bot", () => ({
  verifyBotCallback: async () => true,
  activeProvider: () => "selfhosted",
  createBot: vi.fn(),
  stopBot: mocks.stopBot,
  controlRecording: vi.fn(),
  BOT_NAME: "Arctic",
  BotCapacityError: class extends Error {},
}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/live", () => ({ publish: mocks.publish }));
vi.mock("@/features/server", () => ({
  onMeetingFinished: mocks.onMeetingFinished,
  onTranscriptPersisted: mocks.onTranscriptPersisted,
}));
vi.mock("@/lib/enhance-queue", () => ({ enqueueEnhance: mocks.enqueueEnhance }));
vi.mock("@/lib/anthropic", () => ({
  generateTitleAndRecap: mocks.generateTitleAndRecap,
  agentChatReply: vi.fn(),
  answerChatCommand: vi.fn(),
}));

const testDb = await createTestDatabase();
const db = await import("@/lib/db");
await db.applySchema();
afterAll(() => testDb.drop());
const { POST } = await import("@/app/api/webhooks/bot/route");
const { DELETE } = await import("@/app/api/meetings/[id]/bot/route");

/** Deliver one event and wait for everything it scheduled after the response. */
async function deliver(body: unknown): Promise<number> {
  const res = await POST(
    new Request("http://app.test/api/webhooks/bot", { method: "POST", body: JSON.stringify(body) }),
  );
  await Promise.all(mocks.afterTasks.splice(0));
  return res.status;
}

/** Press Stop on a meeting, as its owner. */
async function stop(id: string): Promise<number> {
  const res = await DELETE(new Request(`http://app.test/api/meetings/${id}/bot`, { method: "DELETE" }), {
    params: Promise.resolve({ id }),
  });
  return res.status;
}

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: "org_1",
    createdBy: "u_1",
    title: "Weekly sync",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: `bot_${id}`,
    startedAt: "2026-10-08T10:00:00.000Z",
    durationSec: 0,
    status: "recording",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  };
}

const line = (botId: string, id: string, t: number, text: string) => ({
  type: "transcript",
  botId,
  segment: { id, t, speaker: "Alice", text },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.generateTitleAndRecap.mockResolvedValue({ title: "Generated", tldr: "" });
  mocks.getSessionCtx.mockResolvedValue({ userId: "u_1", orgId: "org_1", role: "admin", email: "u1@org.test" });
});

describe("bot webhook: a redelivered done", () => {
  it("runs the end-of-meeting work once", async () => {
    await db.upsertMeeting(meeting("m_twice"));
    expect(await deliver({ type: "status", botId: "bot_m_twice", status: "done" })).toBe(200);
    expect(await deliver({ type: "status", botId: "bot_m_twice", status: "done" })).toBe(200);

    expect((await db.getMeetingById("m_twice"))?.status).toBe("done");
    expect(mocks.onMeetingFinished).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueEnhance).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueEnhance).toHaveBeenCalledWith("m_twice");
  });

  it("still lets a failure after done land", async () => {
    await db.upsertMeeting(meeting("m_late_fail"));
    await deliver({ type: "status", botId: "bot_m_late_fail", status: "done" });
    await deliver({ type: "status", botId: "bot_m_late_fail", status: "failed", reason: "boom", code: "capture_failed" });

    const m = await db.getMeetingById("m_late_fail");
    expect(m).toMatchObject({ status: "failed", failureReason: "boom", failureCode: "capture_failed" });
    expect(mocks.enqueueEnhance).toHaveBeenCalledTimes(1);
  });

  it("runs it once when two copies arrive together", async () => {
    // The first request outlived the bot's timeout, so the retry overlaps it.
    await db.upsertMeeting(meeting("m_race"));
    await Promise.all([
      deliver({ type: "status", botId: "bot_m_race", status: "done" }),
      deliver({ type: "status", botId: "bot_m_race", status: "done" }),
    ]);

    expect(mocks.onMeetingFinished).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueEnhance).toHaveBeenCalledTimes(1);
  });

  it("does not let a rejoined meeting's old bot finish it", async () => {
    // The meeting now belongs to the fresh bot; the old one's late "done" is
    // resolved by bot id only, never by meeting id.
    await db.upsertMeeting(meeting("m_rejoined", { botId: "bot_new", status: "scheduled" }));
    await deliver({ type: "status", botId: "bot_old", status: "done" });

    expect((await db.getMeetingById("m_rejoined"))?.status).toBe("scheduled");
    expect(mocks.onMeetingFinished).not.toHaveBeenCalled();
    expect(mocks.enqueueEnhance).not.toHaveBeenCalled();
  });
});

describe("bot webhook: a done after Stop", () => {
  it("still runs the end-of-meeting work, once", async () => {
    await db.upsertMeeting(meeting("m_stopped"));
    await deliver(line("bot_m_stopped", "bot_m_stopped:c0s0", 0, "Hello."));
    // Stop settles the row itself: "done", since something was recorded.
    expect(await stop("m_stopped")).toBe(200);
    expect(mocks.stopBot).toHaveBeenCalledTimes(1);
    expect((await db.getMeetingById("m_stopped"))?.status).toBe("done");
    expect(mocks.onMeetingFinished).not.toHaveBeenCalled();

    // The bot drains its last lines, then reports; maybe more than once.
    await deliver({ type: "status", botId: "bot_m_stopped", status: "done" });
    await deliver({ type: "status", botId: "bot_m_stopped", status: "done" });

    expect(mocks.onMeetingFinished).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueEnhance).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueEnhance).toHaveBeenCalledWith("m_stopped");
  });

  it("lets a rejoined meeting's new bot finish it again", async () => {
    // The claim is per bot: the first bot's finish must not swallow the second's.
    await db.upsertMeeting(meeting("m_second_bot", { botId: "bot_first" }));
    await deliver({ type: "status", botId: "bot_first", status: "done" });
    const current = (await db.getMeetingById("m_second_bot"))!;
    await db.upsertMeeting({ ...current, botId: "bot_second", status: "scheduled" });
    await deliver({ type: "status", botId: "bot_second", status: "done" });

    expect(mocks.onMeetingFinished).toHaveBeenCalledTimes(2);
    expect(mocks.enqueueEnhance).toHaveBeenCalledTimes(2);
  });
});

describe("bot webhook: redelivered and rejoined transcript lines", () => {
  it("stores a redelivered line once", async () => {
    await db.upsertMeeting(meeting("m_dup"));
    await deliver(line("bot_m_dup", "bot_m_dup:c0s0", 0, "Hello."));
    await deliver(line("bot_m_dup", "bot_m_dup:c0s0", 0, "Hello."));

    expect((await db.getMeetingById("m_dup"))?.transcript.map((s) => s.id)).toEqual(["bot_m_dup:c0s0"]);
  });

  it("keeps both bots' first lines across a rejoin", async () => {
    await db.upsertMeeting(meeting("m_rejoin", { botId: "bot_a" }));
    await deliver(line("bot_a", "bot_a:c0s0", 0, "Before the rejoin."));
    // A bare id is what the bot sent before it prefixed them: the fresh bot's
    // c9 would be taken for a redelivery of the old bot's c9 and dropped.
    await deliver(line("bot_a", "c9", 1, "Old bot, bare id."));
    const current = (await db.getMeetingById("m_rejoin"))!;
    await db.upsertMeeting({ ...current, botId: "bot_b", status: "scheduled" });
    await deliver(line("bot_b", "bot_b:c0s0", 2, "After the rejoin."));
    await deliver(line("bot_b", "c9", 3, "New bot, bare id."));

    const texts = (await db.getMeetingById("m_rejoin"))?.transcript.map((s) => s.text);
    expect(texts).toEqual(["Before the rejoin.", "Old bot, bare id.", "After the rejoin."]);
  });
});
