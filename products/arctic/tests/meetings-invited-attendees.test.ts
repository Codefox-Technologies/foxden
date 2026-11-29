import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/meetings/[id] PATCH `invitedAttendees`. Invitees fold into the read
 * predicate (lib/db.ts visibleTo), so whoever edits the list decides who can
 * read a private meeting. Only the owner may change it; the autosave echo of
 * the current list must keep working for everyone who can see the meeting.
 */

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  getMeeting: vi.fn(),
  upsertMeeting: vi.fn(),
  getUsersByEmails: vi.fn(),
  deleteMeeting: vi.fn(),
  publish: vi.fn(),
  deleteMeetingRecordings: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/db", () => ({
  getMeeting: mocks.getMeeting,
  upsertMeeting: mocks.upsertMeeting,
  getUsersByEmails: mocks.getUsersByEmails,
  deleteMeeting: mocks.deleteMeeting,
}));
vi.mock("@/lib/live", () => ({ publish: mocks.publish }));
vi.mock("@/lib/recording-proxy", () => ({ deleteMeetingRecordings: mocks.deleteMeetingRecordings }));
vi.mock("@/lib/email", () => ({
  emailConfigured: () => false,
  checkRateLimit: () => ({ ok: true }),
  sendMeetingShareEmail: vi.fn(),
}));
vi.mock("@/lib/org-brand", () => ({ orgBrand: vi.fn() }));
vi.mock("@/lib/attendees", () => ({
  hydrateAttendeesFromUsers: vi.fn(async (a: unknown) => a),
  isOrgEmail: vi.fn(() => true),
}));
vi.mock("@/lib/tenancy", () => ({ domainOf: (e: string) => e.split("@")[1] ?? "" }));

const { PATCH } = await import("@/app/api/meetings/[id]/route");

const owner = { userId: "u_owner", orgId: "org_a", role: "member" as const, email: "owner@a.test" };
const viewer = { userId: "u_bob", orgId: "org_a", role: "member" as const, email: "bob@a.test" };
const admin = { userId: "u_admin", orgId: "org_a", role: "admin" as const, email: "admin@a.test" };

const bob = { email: "bob@a.test", responseStatus: "accepted" as const, isOrgMember: true };

function meeting(overrides: Record<string, unknown> = {}) {
  return {
    id: "m_1",
    orgId: "org_a",
    createdBy: "u_owner",
    title: "Board prep",
    status: "done",
    visibility: "private",
    rawNotes: "notes",
    invitedAttendees: [bob],
    ...overrides,
  };
}

const params = { params: Promise.resolve({ id: "m_1" }) };
const patch = (body: unknown) =>
  PATCH(new Request("http://app.test/api/meetings/m_1", { method: "PATCH", body: JSON.stringify(body) }), params);
const stored = () => mocks.upsertMeeting.mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUsersByEmails.mockResolvedValue([]);
  mocks.getMeeting.mockResolvedValue(meeting());
});

describe("PATCH invitedAttendees", () => {
  it("refuses an invitee who adds a colleague to a private meeting", async () => {
    mocks.getSessionCtx.mockResolvedValue(viewer);
    const res = await patch({ invitedAttendees: [bob, { email: "carol@a.test" }] });
    expect(res.status).toBe(403);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("refuses a non-owner who removes another invitee, managers included", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({ invitedAttendees: [] })).status).toBe(403);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("lets a non-owner's autosave echo the unchanged list, in any case or order", async () => {
    mocks.getSessionCtx.mockResolvedValue(viewer);
    const res = await patch({ rawNotes: "notes", invitedAttendees: [{ ...bob, email: "Bob@A.test" }] });
    expect(res.status).toBe(200);
    expect(stored()?.rawNotes).toBe("notes");
  });

  it("lets the owner change who is invited", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    const res = await patch({ invitedAttendees: [bob, { email: "carol@a.test" }] });
    expect(res.status).toBe(200);
    expect(stored()?.invitedAttendees.map((a: { email: string }) => a.email)).toEqual([
      "bob@a.test",
      "carol@a.test",
    ]);
  });
});
