import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/meetings/[id]/enhance: who may run Enhance. Anyone who can see a
 * meeting may write its first summary; once one exists, re-running it is the
 * owner's alone (admins included in the refusal), because a re-run replaces
 * the notes for everyone and brings back lines the owner removed.
 */

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  getMeeting: vi.fn(),
  enqueueEnhance: vi.fn(),
  listMembers: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/db", () => ({ getMeeting: mocks.getMeeting }));
vi.mock("@/lib/enhance-queue", () => ({ enqueueEnhance: mocks.enqueueEnhance }));
vi.mock("@/lib/members", () => ({ listMembers: mocks.listMembers }));

const { POST } = await import("@/app/api/meetings/[id]/enhance/route");

const owner = { userId: "u_owner", orgId: "org_a", role: "member" as const, email: "owner@a.test" };
const viewer = { userId: "u_viewer", orgId: "org_a", role: "member" as const, email: "viewer@a.test" };
const admin = { userId: "u_admin", orgId: "org_a", role: "admin" as const, email: "admin@a.test" };

function meeting(overrides: Record<string, unknown> = {}) {
  return {
    id: "m_1",
    orgId: "org_a",
    createdBy: "u_owner",
    status: "done",
    enhancedNotes: "## Notes\n- Kept",
    summary: { tldr: "t", decisions: [], actionItems: [], topics: [] },
    transcript: [{ id: "s1", t: 0, speaker: "A", text: "hello" }],
    ...overrides,
  };
}

const post = () =>
  POST(new Request("http://app.test/api/meetings/m_1/enhance", { method: "POST" }), {
    params: Promise.resolve({ id: "m_1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSessionCtx.mockResolvedValue(owner);
  mocks.getMeeting.mockResolvedValue(meeting());
  mocks.enqueueEnhance.mockResolvedValue({ ...meeting(), enhancement: { state: "queued" } });
  mocks.listMembers.mockResolvedValue([
    { id: "u_owner", email: "owner@a.test", name: "Olive Owner" },
    { id: "u_viewer", email: "viewer@a.test", name: null },
  ]);
});

describe("POST enhance", () => {
  it("re-runs for the owner", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(mocks.enqueueEnhance).toHaveBeenCalledWith("m_1");
  });

  it("refuses a viewer's re-run, naming the owner, and queues nothing", async () => {
    mocks.getSessionCtx.mockResolvedValue(viewer);
    const res = await post();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/Only the owner, Olive Owner, can re-run Enhance/);
    expect(mocks.enqueueEnhance).not.toHaveBeenCalled();
  });

  it("refuses a manager's re-run too: seeing a meeting is not owning it", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await post()).status).toBe(403);
    expect(mocks.enqueueEnhance).not.toHaveBeenCalled();
  });

  it("counts a summary alone, or notes alone, as a write-up to protect", async () => {
    mocks.getSessionCtx.mockResolvedValue(viewer);
    mocks.getMeeting.mockResolvedValue(meeting({ enhancedNotes: null }));
    expect((await post()).status).toBe(403);
    mocks.getMeeting.mockResolvedValue(meeting({ summary: null }));
    expect((await post()).status).toBe(403);
    expect(mocks.enqueueEnhance).not.toHaveBeenCalled();
  });

  it("lets a viewer write the first summary", async () => {
    mocks.getSessionCtx.mockResolvedValue(viewer);
    mocks.getMeeting.mockResolvedValue(meeting({ enhancedNotes: null, summary: null }));
    const res = await post();
    expect(res.status).toBe(200);
    expect(mocks.enqueueEnhance).toHaveBeenCalledWith("m_1");
  });

  it("treats blank notes as no write-up", async () => {
    mocks.getSessionCtx.mockResolvedValue(viewer);
    mocks.getMeeting.mockResolvedValue(meeting({ enhancedNotes: "  \n", summary: null }));
    expect((await post()).status).toBe(200);
  });

  it("still refuses when the member read fails, just without a name", async () => {
    mocks.getSessionCtx.mockResolvedValue(viewer);
    mocks.listMembers.mockRejectedValue(new Error("connection terminated"));
    const res = await post();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/^Only the owner can re-run Enhance/);
  });

  it("keeps a meeting with no owner open to whoever can see it", async () => {
    mocks.getSessionCtx.mockResolvedValue(viewer);
    mocks.getMeeting.mockResolvedValue(meeting({ createdBy: undefined }));
    expect((await post()).status).toBe(200);
  });

  it("says, in the one shared sentence, that a meeting with no transcript has nothing to enhance", async () => {
    mocks.getMeeting.mockResolvedValue(meeting({ enhancedNotes: null, summary: null, transcript: [] }));
    mocks.enqueueEnhance.mockResolvedValue(null); // the queue's transcript floor
    const res = await post();
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      code: "no_transcript",
      error: "Nothing to enhance yet: this meeting has no transcript, or too little of one to write notes from.",
    });
  });

  it("is a 404 for a meeting the caller cannot see, before any owner check", async () => {
    mocks.getSessionCtx.mockResolvedValue(viewer);
    mocks.getMeeting.mockResolvedValue(null);
    expect((await post()).status).toBe(404);
    expect(mocks.listMembers).not.toHaveBeenCalled();
  });
});
