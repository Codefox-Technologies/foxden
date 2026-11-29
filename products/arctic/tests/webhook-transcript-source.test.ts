import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/webhooks/bot, the `transcript` event's `source`: Google Meet's live
 * captions are flagged by the bot, and the route lets exactly that one word
 * through to the database. Anything else is dropped, not stored.
 */

const mocks = vi.hoisted(() => ({
  verifyBotCallback: vi.fn(),
  publish: vi.fn(),
  appendTranscript: vi.fn(),
  publishChange: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    void Promise.resolve().then(task);
  },
}));
vi.mock("@/lib/bot", () => ({ verifyBotCallback: mocks.verifyBotCallback }));
vi.mock("@/lib/live", () => ({ publish: mocks.publish }));
vi.mock("@/features/server", () => ({
  onMeetingFinished: vi.fn(),
  onTranscriptPersisted: vi.fn(),
}));
vi.mock("@/lib/enhance-queue", () => ({ enqueueEnhance: vi.fn() }));
vi.mock("@/lib/db", () => ({
  appendChatMessage: vi.fn(),
  getMeetingByBotId: vi.fn(),
  getMeetingRefByBotId: vi.fn().mockResolvedValue({ id: "m_1", orgId: "org_1" }),
}));
vi.mock("@/lib/webhook-handlers", () => ({
  appendRecording: vi.fn(),
  appendTranscript: mocks.appendTranscript,
  applyStatus: vi.fn(),
  autoTitleByBotId: vi.fn(),
  handleChatCommand: vi.fn(),
  handleParticipantsDetected: vi.fn(),
  newChatMessageId: () => "chat_generated0",
  newSegmentId: () => "seg_generated00",
}));

const { POST } = await import("@/app/api/webhooks/bot/route");

const post = (segment: Record<string, unknown>) =>
  POST(
    new Request("http://app.test/api/webhooks/bot", {
      method: "POST",
      body: JSON.stringify({ type: "transcript", botId: "bot_1", segment }),
    })
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyBotCallback.mockResolvedValue(true);
  mocks.appendTranscript.mockResolvedValue(false);
});

describe("bot webhook: transcript source", () => {
  it("passes a Meet caption line through flagged", async () => {
    const res = await post({ id: "b:m0", t: 8.5, tEnd: 12, speaker: "Alice Chen", text: "We ship Friday.", source: "meet_captions" });
    expect(res.status).toBe(200);
    expect(mocks.appendTranscript).toHaveBeenCalledWith("bot_1", {
      id: "b:m0",
      t: 8.5,
      tEnd: 12,
      source: "meet_captions",
      speaker: "Alice Chen",
      text: "We ship Friday.",
    });
  });

  it.each([["stt_mixed"], ["stt_speaker"]])("passes a transcribed line through with its source (%s)", async (source) => {
    await post({ id: "b:c0s0", t: 0, tEnd: 3, speaker: "Alice", text: "From audio.", source });
    const [, seg] = mocks.appendTranscript.mock.calls[0]!;
    expect(seg).toMatchObject({ source });
  });

  it("leaves a line with no source unflagged, as every line was before", async () => {
    await post({ id: "b:c0", t: 0, speaker: "Alice", text: "From audio." });
    const [, seg] = mocks.appendTranscript.mock.calls[0]!;
    expect(seg).not.toHaveProperty("source");
  });

  it.each([["stt"], [""], [1], [null], [{ a: 1 }], ["MEET_CAPTIONS"], ["meet_captions "], ["stt_mixed "]])(
    "drops a source it does not know (%j) rather than storing it",
    async (source) => {
      await post({ id: "b:x", t: 0, speaker: "Alice", text: "Hello.", source });
      const [, seg] = mocks.appendTranscript.mock.calls[0]!;
      expect(seg).not.toHaveProperty("source");
    }
  );
});
