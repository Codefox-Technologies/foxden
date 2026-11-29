import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/meetings/[id]/redact — removing part of a meeting (beta). Owner only,
 * admins included in the refusal; refused while the call is live; and a click
 * made against content that has since changed removes nothing.
 */

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  getMeeting: vi.fn(),
  upsertMeeting: vi.fn(),
  deleteTranscriptSegments: vi.fn(),
  scrubDeletedContent: vi.fn(),
  publish: vi.fn(),
  scrubAssistCardText: vi.fn(),
  scrubSidecarRedactedText: vi.fn(),
  notifyCrmRedacted: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/db", () => ({
  getMeeting: mocks.getMeeting,
  upsertMeeting: mocks.upsertMeeting,
  deleteTranscriptSegments: mocks.deleteTranscriptSegments,
  scrubDeletedContent: mocks.scrubDeletedContent,
}));
vi.mock("@/lib/live", () => ({ publish: mocks.publish }));
vi.mock("@/lib/crm-notify", () => ({ notifyCrmRedacted: mocks.notifyCrmRedacted }));
vi.mock("@/features/sidecar/agent-assist/server/store", () => ({
  scrubAssistCardText: mocks.scrubAssistCardText,
}));
vi.mock("@/features/sidecar/server/store", () => ({
  scrubSidecarRedactedText: mocks.scrubSidecarRedactedText,
}));

const { POST } = await import("@/app/api/meetings/[id]/redact/route");

const owner = { userId: "u_owner", orgId: "org_a", role: "member" as const, email: "owner@a.test" };
const admin = { userId: "u_admin", orgId: "org_a", role: "admin" as const, email: "admin@a.test" };

function meeting(overrides: Record<string, unknown> = {}) {
  return {
    id: "m_1",
    orgId: "org_a",
    createdBy: "u_owner",
    status: "done",
    enhancedNotes: "## Notes\n- Keep this\n- Drop this",
    summary: { tldr: "t", decisions: ["d1"], actionItems: [], topics: ["x"] },
    transcript: [],
    ...overrides,
  };
}

const post = (body: unknown) =>
  POST(new Request("http://app.test/api/meetings/m_1/redact", { method: "POST", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: "m_1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSessionCtx.mockResolvedValue(owner);
  mocks.getMeeting.mockResolvedValue(meeting());
  mocks.scrubAssistCardText.mockResolvedValue(0);
  mocks.scrubSidecarRedactedText.mockResolvedValue(0);
  mocks.notifyCrmRedacted.mockResolvedValue(undefined);
});

describe("POST redact", () => {
  it("removes one notes line for the owner and scrubs", async () => {
    const res = await post({ target: "notes", line: 2, text: "- Drop this" });
    expect(res.status).toBe(200);
    expect(mocks.upsertMeeting).toHaveBeenCalledWith(
      expect.objectContaining({ enhancedNotes: "## Notes\n- Keep this" }),
    );
    expect(mocks.scrubDeletedContent).toHaveBeenCalled();
  });

  it("deletes transcript segments through the scoped helper", async () => {
    mocks.deleteTranscriptSegments.mockResolvedValue(2);
    expect((await post({ target: "transcript", segIds: ["s1", "s2"] })).status).toBe(200);
    expect(mocks.deleteTranscriptSegments).toHaveBeenCalledWith("m_1", ["s1", "s2"]);
  });

  it("scrubs Agent Assist card text quoted from the transcript, then the WAL", async () => {
    mocks.deleteTranscriptSegments.mockResolvedValue(1);
    mocks.scrubAssistCardText.mockResolvedValue(3);
    expect((await post({ target: "transcript", segIds: ["s1"] })).status).toBe(200);
    expect(mocks.scrubAssistCardText).toHaveBeenCalledWith("m_1", "org_a");
    expect(mocks.scrubDeletedContent).toHaveBeenCalled();
    expect(mocks.scrubAssistCardText.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.deleteTranscriptSegments.mock.invocationCallOrder[0],
    );
  });

  it("still scrubs card text on a stale retry, so a failed earlier scrub is completed", async () => {
    mocks.deleteTranscriptSegments.mockResolvedValue(0);
    expect((await post({ target: "transcript", segIds: ["s1"] })).status).toBe(409);
    expect(mocks.scrubAssistCardText).toHaveBeenCalledWith("m_1", "org_a");
  });

  it("scrubs Sidecar's verbatim quotes of the removed lines, then the WAL", async () => {
    mocks.deleteTranscriptSegments.mockResolvedValue(1);
    mocks.scrubSidecarRedactedText.mockResolvedValue(2);
    expect((await post({ target: "transcript", segIds: ["s1"] })).status).toBe(200);
    expect(mocks.scrubSidecarRedactedText).toHaveBeenCalledWith("m_1", "org_a");
    expect(mocks.scrubDeletedContent).toHaveBeenCalled();
    expect(mocks.scrubSidecarRedactedText.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.deleteTranscriptSegments.mock.invocationCallOrder[0],
    );
  });

  it("still scrubs Sidecar quotes on a stale retry", async () => {
    mocks.deleteTranscriptSegments.mockResolvedValue(0);
    expect((await post({ target: "transcript", segIds: ["s1"] })).status).toBe(409);
    expect(mocks.scrubSidecarRedactedText).toHaveBeenCalledWith("m_1", "org_a");
  });

  it("does not checkpoint the WAL when nothing derived was scrubbed", async () => {
    mocks.deleteTranscriptSegments.mockResolvedValue(1);
    expect((await post({ target: "transcript", segIds: ["s1"] })).status).toBe(200);
    expect(mocks.scrubDeletedContent).not.toHaveBeenCalled();
  });

  it("leaves Sidecar state alone for notes and summary redactions", async () => {
    await post({ target: "notes", line: 2, text: "- Drop this" });
    await post({ target: "summary", field: "tldr" });
    expect(mocks.scrubSidecarRedactedText).not.toHaveBeenCalled();
  });

  it("leaves card text alone for notes and summary redactions", async () => {
    await post({ target: "notes", line: 2, text: "- Drop this" });
    await post({ target: "summary", field: "tldr" });
    expect(mocks.scrubAssistCardText).not.toHaveBeenCalled();
  });

  it("refuses a manager who is not the owner", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await post({ target: "summary", field: "tldr" })).status).toBe(403);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("refuses while the call is live", async () => {
    mocks.getMeeting.mockResolvedValue(meeting({ status: "recording" }));
    expect((await post({ target: "transcript", segIds: ["s1"] })).status).toBe(409);
    expect(mocks.deleteTranscriptSegments).not.toHaveBeenCalled();
  });

  it("refuses while an Enhance is queued or running", async () => {
    mocks.getMeeting.mockResolvedValue(meeting({ enhancement: { state: "running", updatedAt: "" } }));
    expect((await post({ target: "notes", line: 2, text: "- Drop this" })).status).toBe(409);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("stamps when notes were redacted, never what", async () => {
    await post({ target: "summary", field: "tldr" });
    const written = mocks.upsertMeeting.mock.calls[0][0];
    expect(typeof written.notesRedactedAt).toBe("string");
  });

  it("removes nothing when the content changed under the click", async () => {
    expect((await post({ target: "notes", line: 2, text: "- Something else" })).status).toBe(409);
    mocks.deleteTranscriptSegments.mockResolvedValue(0);
    expect((await post({ target: "transcript", segIds: ["gone"] })).status).toBe(409);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("rejects a malformed body", async () => {
    expect((await post({ target: "recording" })).status).toBe(400);
  });
});

/**
 * A CRM holding the meeting holds its transcript and summary too, so removing
 * either hands the meeting back to the bridge (which decides whether the CRM
 * holds it: lib/crm-notify.test.ts). A stale answer does too: it is also what a
 * retry gets after a failure past the removal. The AI notes are not in the
 * event, so a notes removal pushes nothing. A refused request changed nothing.
 */
describe("POST redact: the CRM's copy", () => {
  it("re-pushes the meeting as it is after the removal", async () => {
    mocks.deleteTranscriptSegments.mockResolvedValue(1);
    const after = meeting({ transcript: [{ id: "s2", t: 15, speaker: "A", text: "kept" }] });
    mocks.getMeeting.mockResolvedValueOnce(meeting()).mockResolvedValueOnce(after);
    expect((await post({ target: "transcript", segIds: ["s1"] })).status).toBe(200);
    expect(mocks.notifyCrmRedacted).toHaveBeenCalledTimes(1);
    expect(mocks.notifyCrmRedacted).toHaveBeenCalledWith(after);
  });

  it("re-pushes after a summary removal, and not after a notes removal", async () => {
    expect((await post({ target: "notes", line: 2, text: "- Drop this" })).status).toBe(200);
    expect(mocks.notifyCrmRedacted).not.toHaveBeenCalled();
    expect((await post({ target: "summary", field: "tldr" })).status).toBe(200);
    expect(mocks.notifyCrmRedacted).toHaveBeenCalledTimes(1);
  });

  it("still pushes on a stale answer, so a retry after a failure past the removal is not lost", async () => {
    // First attempt: the line is deleted, then a scrub throws before the push.
    mocks.deleteTranscriptSegments.mockResolvedValueOnce(1);
    mocks.scrubAssistCardText.mockRejectedValueOnce(new Error("db blip"));
    await expect(post({ target: "transcript", segIds: ["s1"] })).rejects.toThrow("db blip");
    expect(mocks.notifyCrmRedacted).not.toHaveBeenCalled();
    // The retry finds nothing left to remove: 409, and the push goes out.
    mocks.deleteTranscriptSegments.mockResolvedValueOnce(0);
    expect((await post({ target: "transcript", segIds: ["s1"] })).status).toBe(409);
    expect(mocks.notifyCrmRedacted).toHaveBeenCalledTimes(1);
    // A stale notes answer does not: the notes never reach the CRM.
    expect((await post({ target: "notes", line: 2, text: "- Something else" })).status).toBe(409);
    expect(mocks.notifyCrmRedacted).toHaveBeenCalledTimes(1);
  });

  it("does not push when the request was refused", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await post({ target: "summary", field: "tldr" })).status).toBe(403);
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting({ status: "recording" }));
    expect((await post({ target: "summary", field: "tldr" })).status).toBe(409);
    expect(mocks.notifyCrmRedacted).not.toHaveBeenCalled();
  });

  it("answers the removal even when the push fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.notifyCrmRedacted.mockRejectedValue(new Error("queue down"));
    expect((await post({ target: "summary", field: "tldr" })).status).toBe(200);
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("meeting=m_1")));
    error.mockRestore();
  });
});
