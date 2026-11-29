import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));
vi.mock("./db", () => ({
  getMeetingById: vi.fn(),
  listPendingRetranscribeIds: vi.fn(async () => []),
  listTranscriptAfter: vi.fn(async () => ({ segments: [], lastSeq: 0 })),
  swapTranscriptSegments: vi.fn(async () => 1),
  upsertMeeting: vi.fn(async (m: Meeting) => m),
}));
vi.mock("./deployment", () => ({ botServiceSecret: () => "s" }));
vi.mock("./corrections-config", () => ({ correctionLlmConfig: vi.fn(() => ({})) }));
vi.mock("./corrections-run", () => ({ runCorrectionPass: vi.fn() }));
vi.mock("./enhance-queue", () => ({ enqueueEnhance: vi.fn(async (id: string) => ({ id })) }));
vi.mock("./live", () => ({ publish: vi.fn() }));
vi.mock("./retranscribe-attribute", () => ({
  attributeFullTranscript: vi.fn(() => [{ id: "n1" }]),
  decideRetranscribe: vi.fn(() => "run"),
  validateFullTranscript: vi.fn(() => ({ ok: true })),
}));
vi.mock("./long-post", () => ({ postAndWait: vi.fn() }));
vi.mock("./recording-proxy", () => ({
  deleteRecordingFile: vi.fn(async () => true),
  recordingName: () => "rec",
  recordingOrigin: () => "http://bot",
}));
vi.mock("./suite-events", () => ({ announceMeetingEnded: vi.fn(async () => {}) }));

const db = vi.mocked(await import("./db"));
const corrections = vi.mocked(await import("./corrections-run"));
const enhance = vi.mocked(await import("./enhance-queue"));
const post = vi.mocked(await import("./long-post"));
const { enqueueRetranscribe } = await import("./retranscribe-queue");

const MEETING = {
  id: "m_000000000001",
  orgId: "org_1",
  botId: "bot_1",
  fullAudio: [{ id: "cap1", captureSkewMs: 0 }],
  transcript: [],
} as unknown as Meeting;

const settle = () => new Promise((r) => setTimeout(r, 50));

beforeEach(() => {
  vi.clearAllMocks();
  db.getMeetingById.mockImplementation(async () => structuredClone(MEETING));
  post.postAndWait.mockResolvedValue({
    status: 200,
    retryAfter: null,
    body: { duration: 60, segments: [{ start: 0, end: 5, text: "hello there" }] },
  } as never);
});

describe("retranscribe queue", () => {
  it("keeps the done state and never re-queues when a step after the swap throws", async () => {
    corrections.runCorrectionPass.mockRejectedValue(new Error("boom"));
    // The correction wrapper swallows its own failure; make the failure escape
    // from the notes step instead, which sits after the swap too.
    enhance.enqueueEnhance.mockRejectedValueOnce(new Error("notes queue down")).mockResolvedValue({ id: "x" } as never);

    await enqueueRetranscribe(MEETING.id);
    await settle();

    expect(db.swapTranscriptSegments).toHaveBeenCalledTimes(1);
    expect(post.postAndWait).toHaveBeenCalledTimes(1); // no second pass
    const states = db.upsertMeeting.mock.calls.map((c) => c[0].retranscribe?.state);
    expect(states).not.toContain("failed");
    expect(states).toContain("done");
    expect(states[states.length - 1]).toBe("done");
  });
});
