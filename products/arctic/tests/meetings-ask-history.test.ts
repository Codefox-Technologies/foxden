import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/meetings/[id]/ask reads the series history as the person asking. The
 * scoping itself is tested against Postgres in lib/meeting-history.test.ts;
 * this pins the wiring, because dropping the viewer reopens the leak (a
 * colleague's Ask reading recaps of the owner's private meetings) silently.
 */

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  getMeeting: vi.fn(),
  askMeeting: vi.fn(),
  priorMeetings: vi.fn(),
  config: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/db", () => ({ getMeeting: mocks.getMeeting }));
vi.mock("@/lib/anthropic", () => ({ askMeeting: mocks.askMeeting }));
vi.mock("@/lib/app-config", () => ({ config: mocks.config }));
vi.mock("@/lib/meeting-history", () => ({ priorMeetings: mocks.priorMeetings }));

const { POST } = await import("@/app/api/meetings/[id]/ask/route");

const viewer = { userId: "u_viewer", orgId: "org_a", role: "member" as const, email: "viewer@a.test" };
const meeting = {
  id: "m_1",
  orgId: "org_a",
  createdBy: "u_owner",
  title: "Board prep",
  transcript: [],
  invitedAttendees: [],
  enhancedNotes: null,
  summary: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSessionCtx.mockResolvedValue(viewer);
  mocks.getMeeting.mockResolvedValue(meeting);
  mocks.priorMeetings.mockResolvedValue([]);
  mocks.askMeeting.mockResolvedValue("An answer.");
  // The default install: no assistant settings at all.
  mocks.config.mockReturnValue(undefined);
});

describe("POST ask", () => {
  it("reads prior meetings as the viewer, not as the owner", async () => {
    const res = await POST(
      new Request("http://app.test/api/meetings/m_1/ask", {
        method: "POST",
        body: JSON.stringify({ question: "What did we agree last week?" }),
      }),
      { params: Promise.resolve({ id: "m_1" }) },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("An answer.");
    expect(mocks.priorMeetings).toHaveBeenCalledWith(meeting, { viewer });
  });

  it("hands the model the meeting's speaker renames", async () => {
    mocks.getMeeting.mockResolvedValue({ ...meeting, speakerNames: { spk_a: "Zoltan" } });
    const res = await POST(
      new Request("http://app.test/api/meetings/m_1/ask", {
        method: "POST",
        body: JSON.stringify({ question: "Who spoke first?" }),
      }),
      { params: Promise.resolve({ id: "m_1" }) },
    );
    expect(await res.text()).toBe("An answer.");
    expect(mocks.askMeeting.mock.calls[0]![5]).toMatchObject({ speakerNames: { spk_a: "Zoltan" } });
  });
});

describe("POST ask when the install hands questions to another chat", () => {
  const post = () =>
    POST(
      new Request("http://app.test/api/meetings/m_1/ask", {
        method: "POST",
        body: JSON.stringify({ question: "What did we agree?" }),
      }),
      { params: Promise.resolve({ id: "m_1" }) },
    );

  it("is switched off, so there is one chat and not two", async () => {
    mocks.config.mockImplementation((key: string) =>
      ({ ASSISTANT_CHAT_URL: "https://platform.example.test/acme-chat", ASSISTANT_NAME: "Firm agent" })[key],
    );
    const res = await post();
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toContain("Firm agent");
    expect(mocks.askMeeting).not.toHaveBeenCalled();
    expect(mocks.getMeeting).not.toHaveBeenCalled();
  });

  it("still answers when only a name is set", async () => {
    mocks.config.mockImplementation((key: string) => ({ ASSISTANT_NAME: "Firm agent" })[key]);
    const res = await post();
    expect(res.status).toBe(200);
    expect(mocks.askMeeting).toHaveBeenCalled();
  });

  it("is still behind sign-in", async () => {
    mocks.config.mockImplementation((key: string) =>
      ({ ASSISTANT_CHAT_URL: "https://platform.example.test/acme-chat" })[key],
    );
    mocks.getSessionCtx.mockResolvedValue(null);
    expect((await post()).status).toBe(401);
  });

  it("fails loudly on a chat address it would not have saved", async () => {
    mocks.config.mockImplementation((key: string) => ({ ASSISTANT_CHAT_URL: "http://platform.example.test/acme-chat" })[key]);
    await expect(post()).rejects.toThrow(/ASSISTANT_CHAT_URL/);
  });
});
