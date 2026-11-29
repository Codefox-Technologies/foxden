import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/meetings/[id] — archive (PATCH `archived`) and DELETE.
 *
 * Both take a meeting off everyone's list, so both are owner-only (admins
 * included) rather than anyone-who-can-see-it; DELETE additionally refuses a
 * live meeting, and removes the recording files after the row.
 */

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  getMeeting: vi.fn(),
  upsertMeeting: vi.fn(),
  getUsersByEmails: vi.fn(),
  deleteMeeting: vi.fn(),
  recordActivity: vi.fn(),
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
vi.mock("@/lib/activity", () => ({ recordActivity: mocks.recordActivity }));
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

const { PATCH, DELETE } = await import("@/app/api/meetings/[id]/route");

const owner = { userId: "u_owner", orgId: "org_a", role: "member" as const, email: "owner@a.test" };
const other = { userId: "u_other", orgId: "org_a", role: "member" as const, email: "other@a.test" };
const admin = { userId: "u_admin", orgId: "org_a", role: "admin" as const, email: "admin@a.test" };

function meeting(overrides: Record<string, unknown> = {}) {
  return {
    id: "m_1",
    orgId: "org_a",
    createdBy: "u_owner",
    title: "Quarterly sync",
    status: "done",
    visibility: "org",
    ...overrides,
  };
}

const params = { params: Promise.resolve({ id: "m_1" }) };
const patch = (body: unknown) =>
  PATCH(new Request("http://app.test/api/meetings/m_1", { method: "PATCH", body: JSON.stringify(body) }), params);
const del = () => DELETE(new Request("http://app.test/api/meetings/m_1", { method: "DELETE" }), params);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUsersByEmails.mockResolvedValue([]);
  mocks.deleteMeetingRecordings.mockResolvedValue(undefined);
});

describe("PATCH archived", () => {
  it("stamps archivedAt for the owner and clears it on unarchive", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting());
    const res = await patch({ archived: true });
    expect(res.status).toBe(200);
    expect(typeof (await res.json()).meeting.archivedAt).toBe("string");

    mocks.getMeeting.mockResolvedValue(meeting({ archivedAt: "2026-09-01T00:00:00.000Z" }));
    const back = await patch({ archived: false });
    expect((await back.json()).meeting.archivedAt).toBeUndefined();
  });

  it("keeps the original time when archived twice", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting({ archivedAt: "2026-09-01T00:00:00.000Z" }));
    const res = await patch({ archived: true });
    expect((await res.json()).meeting.archivedAt).toBe("2026-09-01T00:00:00.000Z");
  });

  it("refuses anyone but the owner, managers included", async () => {
    mocks.getMeeting.mockResolvedValue(meeting());
    mocks.getSessionCtx.mockResolvedValue(other);
    expect((await patch({ archived: true })).status).toBe(403);
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({ archived: true })).status).toBe(403);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting());
    expect((await patch({ archived: "yes" })).status).toBe(400);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });
});

describe("DELETE", () => {
  it("deletes for the owner", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting());
    expect((await del()).status).toBe(200);
    expect(mocks.deleteMeeting).toHaveBeenCalledWith("m_1", "org_a");
    // The workspace's activity log keeps it (lib/activity.ts): ids only.
    expect(mocks.recordActivity).toHaveBeenCalledWith({ orgId: "org_a", actorId: owner.userId, action: "meeting.deleted", subjectType: "meeting", subjectId: "m_1" });
  });

  it("refuses a member who can merely see it", async () => {
    mocks.getSessionCtx.mockResolvedValue(other);
    mocks.getMeeting.mockResolvedValue(meeting());
    expect((await del()).status).toBe(403);
    expect(mocks.deleteMeeting).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it("refuses a manager who is not the owner, but lets anyone delete an ownerless meeting", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.getMeeting.mockResolvedValue(meeting());
    expect((await del()).status).toBe(403);
    expect(mocks.deleteMeeting).not.toHaveBeenCalled();
    mocks.getSessionCtx.mockResolvedValue(other);
    mocks.getMeeting.mockResolvedValue(meeting({ createdBy: undefined }));
    expect((await del()).status).toBe(200);
  });

  it("removes the row first, then the recording files", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    const m = meeting({ botId: "bot_1", recordings: [{ id: "r1" }] });
    mocks.getMeeting.mockResolvedValue(m);
    expect((await del()).status).toBe(200);
    expect(mocks.deleteMeeting).toHaveBeenCalledWith("m_1", "org_a");
    expect(mocks.deleteMeetingRecordings).toHaveBeenCalledWith(m);
    expect(mocks.deleteMeeting.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.deleteMeetingRecordings.mock.invocationCallOrder[0],
    );
  });

  it("refuses a live meeting", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting({ status: "recording" }));
    expect((await del()).status).toBe(409);
    expect(mocks.deleteMeeting).not.toHaveBeenCalled();
  });
});
