import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Meeting } from "@/lib/types";
import { createTestDatabase } from "./pg";

/**
 * POST /api/webhooks/bot: the telemetry a bot sends about how its meeting
 * went, against a real store.
 *
 * A terminal status carries why the call ended (`endReason`) and, on Meet,
 * Meet's answer to the bot's device registration (`meetDevice`); a separate
 * `usage` event reports what the meeting cost the bot's box. All of it
 * arrives over the network, so each value is checked against the app's own
 * vocabulary and bounds before it is stored, and none of it may change how
 * the status itself is applied.
 */

const mocks = vi.hoisted(() => ({
  verify: vi.fn(async () => true),
  publish: vi.fn(),
  onMeetingFinished: vi.fn(),
  onTranscriptPersisted: vi.fn(),
  enqueueEnhance: vi.fn(),
  generateTitleAndRecap: vi.fn(),
  afterTasks: [] as Promise<unknown>[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    mocks.afterTasks.push(Promise.resolve().then(task));
  },
}));
vi.mock("@/lib/bot", () => ({
  verifyBotCallback: mocks.verify,
  activeProvider: () => "selfhosted",
  createBot: vi.fn(),
  BOT_NAME: "Arctic",
}));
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
const sql = db.getDb()!;
afterAll(() => testDb.drop());
const { POST } = await import("@/app/api/webhooks/bot/route");

/** Deliver one event and wait for everything it scheduled after the response. */
async function deliver(body: unknown): Promise<number> {
  const res = await POST(
    new Request("http://app.test/api/webhooks/bot", { method: "POST", body: JSON.stringify(body) }),
  );
  await Promise.all(mocks.afterTasks.splice(0));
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

const usage = {
  wallSec: 1834.2,
  cpuSec: 512.7,
  avgCores: 0.28,
  peakWindowCores: 0.91,
  peakMemMb: 1210,
  peakAnonMb: 804,
  samples: 123,
};

async function usageRows(botId: string) {
  return sql<Record<string, unknown>[]>`select * from bot_usage where bot_id = ${botId}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verify.mockResolvedValue(true);
  mocks.generateTitleAndRecap.mockResolvedValue({ title: "Generated", tldr: "" });
});

describe("bot webhook: why the call ended", () => {
  it("stores a known end reason from done", async () => {
    await db.upsertMeeting(meeting("m_alone"));
    expect(await deliver({ type: "status", botId: "bot_m_alone", status: "done", endReason: "alone" })).toBe(200);

    const m = await db.getMeetingById("m_alone");
    expect(m).toMatchObject({ status: "done", endReason: "alone" });
    expect(mocks.enqueueEnhance).toHaveBeenCalledWith("m_alone");
  });

  it("drops an unknown end reason and still applies the done", async () => {
    await db.upsertMeeting(meeting("m_odd"));
    expect(await deliver({ type: "status", botId: "bot_m_odd", status: "done", endReason: "bored" })).toBe(200);

    const m = await db.getMeetingById("m_odd");
    expect(m?.status).toBe("done");
    expect(m?.endReason).toBeUndefined();
    expect(mocks.enqueueEnhance).toHaveBeenCalledWith("m_odd");
  });

  it("stores it on a meeting Stop already settled, where the bot's own done lands", async () => {
    await db.upsertMeeting(meeting("m_stopped", { status: "done" }));
    await deliver({ type: "status", botId: "bot_m_stopped", status: "done", endReason: "stopped" });

    expect((await db.getMeetingById("m_stopped"))?.endReason).toBe("stopped");
  });

  it("ignores telemetry on a status that is not terminal", async () => {
    await db.upsertMeeting(meeting("m_live", { status: "joining" }));
    await deliver({
      type: "status",
      botId: "bot_m_live",
      status: "in_call",
      endReason: "alone",
      meetDevice: { httpStatus: 200, flag: 0 },
    });

    const m = await db.getMeetingById("m_live");
    expect(m?.status).toBe("in_call");
    expect(m?.endReason).toBeUndefined();
    expect(m?.meetDevice).toBeUndefined();
  });
});

describe("bot webhook: what the audio chunks came to", () => {
  it("stores the counts from done", async () => {
    await db.upsertMeeting(meeting("m_stt_down"));
    const transcriptHealth = { speech: 0, noSpeech: 1, silence: 2, lost: 37 };
    expect(await deliver({ type: "status", botId: "bot_m_stt_down", status: "done", transcriptHealth })).toBe(200);

    expect((await db.getMeetingById("m_stt_down"))?.transcriptHealth).toEqual(transcriptHealth);
  });

  it("drops counts that are not four whole, non-negative numbers, and still applies the status", async () => {
    await db.upsertMeeting(meeting("m_stt_bad"));
    await deliver({
      type: "status",
      botId: "bot_m_stt_bad",
      status: "done",
      transcriptHealth: { speech: -1, noSpeech: 0, silence: 0, lost: 1.5 },
    });

    const m = await db.getMeetingById("m_stt_bad");
    expect(m?.status).toBe("done");
    expect(m?.transcriptHealth).toBeUndefined();
  });
});

describe("bot webhook: Meet's device answer", () => {
  it("leaves a failed status as it was, with the answer beside it and no end reason", async () => {
    await db.upsertMeeting(meeting("m_refused", { status: "joining" }));
    await deliver({
      type: "status",
      botId: "bot_m_refused",
      status: "failed",
      reason: "Google Meet wouldn't let the bot in",
      code: "join_blocked",
      endReason: "alone",
      meetDevice: { httpStatus: 200, flag: 2 },
    });

    const m = await db.getMeetingById("m_refused");
    expect(m).toMatchObject({
      status: "failed",
      failureReason: "Google Meet wouldn't let the bot in",
      failureCode: "join_blocked",
      meetDevice: { httpStatus: 200, flag: 2 },
    });
    expect(m?.endReason).toBeUndefined();
    const [row] = await sql<{ failure_code: string }[]>`select failure_code from meetings where id = 'm_refused'`;
    expect(row.failure_code).toBe("join_blocked");
  });

  it("keeps an unreadable flag as null", async () => {
    await db.upsertMeeting(meeting("m_unread"));
    await deliver({ type: "status", botId: "bot_m_unread", status: "done", meetDevice: { httpStatus: 200, flag: null } });

    expect((await db.getMeetingById("m_unread"))?.meetDevice).toEqual({ httpStatus: 200, flag: null });
  });

  it.each([
    ["an impossible HTTP status", { httpStatus: 42, flag: 0 }],
    ["a fractional status", { httpStatus: 200.5, flag: 0 }],
    ["a negative flag", { httpStatus: 200, flag: -1 }],
    ["a flag past 32 bits", { httpStatus: 200, flag: 2 ** 40 }],
    ["a flag given as text", { httpStatus: 200, flag: "1" }],
    ["no object at all", "200/1"],
  ])("drops %s and still applies the status", async (_label, meetDevice) => {
    const id = `m_bad_${Math.random().toString(36).slice(2, 8)}`;
    await db.upsertMeeting(meeting(id, { status: "joining" }));
    await deliver({ type: "status", botId: `bot_${id}`, status: "failed", code: "join_blocked", meetDevice });

    const m = await db.getMeetingById(id);
    expect(m).toMatchObject({ status: "failed", failureCode: "join_blocked" });
    expect(m?.meetDevice).toBeUndefined();
  });

  it("describes the latest bot: a terminal status that says nothing clears what the last one said", async () => {
    await db.upsertMeeting(meeting("m_rejoin", { botId: "bot_first" }));
    await deliver({
      type: "status",
      botId: "bot_first",
      status: "done",
      endReason: "call_ended",
      meetDevice: { httpStatus: 200, flag: 1 },
    });
    const current = (await db.getMeetingById("m_rejoin"))!;
    await db.upsertMeeting({ ...current, botId: "bot_second", status: "scheduled" });
    await deliver({ type: "status", botId: "bot_second", status: "done" });

    const m = await db.getMeetingById("m_rejoin");
    expect(m?.endReason).toBeUndefined();
    expect(m?.meetDevice).toBeUndefined();
  });
});

describe("bot webhook: usage reports", () => {
  it("stores one row, with the meeting and platform the bot belongs to", async () => {
    await db.upsertMeeting(meeting("m_cost", { platform: "teams" }));
    expect(await deliver({ type: "usage", botId: "bot_m_cost", usage })).toBe(200);

    const rows = await usageRows("bot_m_cost");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      bot_id: "bot_m_cost",
      meeting_id: "m_cost",
      platform: "teams",
      wall_sec: 1834.2,
      cpu_sec: 512.7,
      avg_cores: 0.28,
      peak_window_cores: 0.91,
      peak_mem_mb: 1210,
      peak_anon_mb: 804,
      samples: 123,
    });
  });

  it("treats a redelivered report as a no-op: the first one stands", async () => {
    await db.upsertMeeting(meeting("m_twice"));
    expect(await deliver({ type: "usage", botId: "bot_m_twice", usage })).toBe(200);
    expect(await deliver({ type: "usage", botId: "bot_m_twice", usage: { ...usage, cpuSec: 9_999 } })).toBe(200);

    const rows = await usageRows("bot_m_twice");
    expect(rows).toHaveLength(1);
    expect(rows[0].cpu_sec).toBe(512.7);
  });

  it("stores a report whose bot no meeting carries any more, without a meeting", async () => {
    expect(await deliver({ type: "usage", botId: "bot_gone", usage })).toBe(200);

    const rows = await usageRows("bot_gone");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ meeting_id: null, platform: null });
  });

  it("keeps the peaks a meter could not read as null", async () => {
    const partial = { ...usage, peakWindowCores: null, peakMemMb: null, peakAnonMb: null };
    expect(await deliver({ type: "usage", botId: "bot_short", usage: partial })).toBe(200);

    expect((await usageRows("bot_short"))[0]).toMatchObject({
      peak_window_cores: null,
      peak_mem_mb: null,
      peak_anon_mb: null,
    });
  });

  it.each([
    ["no report", undefined],
    ["a missing field", { ...usage, samples: undefined }],
    ["a negative number", { ...usage, cpuSec: -1 }],
    ["a number as text", { ...usage, wallSec: "1834" }],
    ["a day and more of wall time", { ...usage, wallSec: 86_401 }],
    ["a fractional memory peak", { ...usage, peakMemMb: 12.5 }],
    ["a fractional sample count", { ...usage, samples: 1.5 }],
  ])("refuses %s with a 400 and stores nothing", async (_label, report) => {
    const botId = `bot_junk_${Math.random().toString(36).slice(2, 8)}`;
    expect(await deliver({ type: "usage", botId, usage: report })).toBe(400);
    expect(await usageRows(botId)).toHaveLength(0);
  });

  it("refuses a report with a bad signature", async () => {
    mocks.verify.mockResolvedValueOnce(false);
    expect(await deliver({ type: "usage", botId: "bot_forged", usage })).toBe(401);
    expect(await usageRows("bot_forged")).toHaveLength(0);
  });
});
