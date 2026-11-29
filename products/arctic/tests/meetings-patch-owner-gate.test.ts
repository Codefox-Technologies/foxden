import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/meetings/[id] PATCH — title and notes are the owner's to change, a
 * viewer's unchanged autosave echo still passes, speaker names stay shared work.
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
const other = { userId: "u_other", orgId: "org_a", role: "member" as const, email: "other@a.test" };
const admin = { userId: "u_admin", orgId: "org_a", role: "admin" as const, email: "admin@a.test" };

function meeting(overrides: Record<string, unknown> = {}) {
  return {
    id: "m_1",
    orgId: "org_a",
    createdBy: "u_owner",
    title: "Quarterly sync",
    status: "upcoming",
    organizerSelf: true,
    visibility: "org",
    rawNotes: "notes",
    ...overrides,
  };
}

const params = { params: Promise.resolve({ id: "m_1" }) };
const patch = (body: unknown) =>
  PATCH(new Request("http://app.test/api/meetings/m_1", { method: "PATCH", body: JSON.stringify(body) }), params);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUsersByEmails.mockResolvedValue([]);
  mocks.getMeeting.mockResolvedValue(meeting());
});

describe("PATCH owner gates", () => {
  it("refuses a viewer who changes the title or the notes", async () => {
    mocks.getSessionCtx.mockResolvedValue(other);
    for (const body of [{ title: "Renamed" }, { rawNotes: "overwritten" }]) {
      const res = await patch(body);
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe("Only the owner can edit this meeting's notes and title");
    }
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("lets a viewer's unchanged autosave echo through, visibility included", async () => {
    mocks.getSessionCtx.mockResolvedValue(other);
    const res = await patch({ title: "Quarterly sync", rawNotes: "notes", visibility: "org" });
    expect(res.status).toBe(200);
  });

  it("refuses a viewer who changes visibility", async () => {
    mocks.getSessionCtx.mockResolvedValue(other);
    expect((await patch({ visibility: "private" })).status).toBe(403);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("keeps speakerNames open to a viewer", async () => {
    mocks.getSessionCtx.mockResolvedValue(other);
    expect((await patch({ speakerNames: { a: "Ana" } })).status).toBe(200);
    expect(mocks.upsertMeeting).toHaveBeenCalled();
  });

  it("lets the owner change the title and notes", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    expect((await patch({ title: "Renamed", rawNotes: "new" })).status).toBe(200);
  });
});
