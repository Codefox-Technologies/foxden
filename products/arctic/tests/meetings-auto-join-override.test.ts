import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/meetings/[id] — the per-meeting "Record" / "Don't record" choice
 * (PATCH `autoJoinOverride`, ARC-76). Both the calendar popover and the
 * meeting page write it through this route, so this is where the promise
 * lives: only the owner can change it, only while the meeting is upcoming,
 * and what is stored is what the scheduler later reads.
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
});

describe("PATCH autoJoinOverride", () => {
  it("lets the owner skip one meeting and stores the choice", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting());
    const res = await patch({ autoJoinOverride: "skip" });
    expect(res.status).toBe(200);
    expect((await res.json()).meeting.autoJoinOverride).toBe("skip");
    // Persisted on the row, so a reload reads the same choice back.
    expect(stored()?.autoJoinOverride).toBe("skip");
  });

  it("lets the owner allow it again, and clearing falls back to their rule", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting({ autoJoinOverride: "skip" }));
    const join = await patch({ autoJoinOverride: "join" });
    expect(join.status).toBe(200);
    expect(stored()?.autoJoinOverride).toBe("join");

    const cleared = await patch({ autoJoinOverride: null });
    expect(cleared.status).toBe(200);
    expect(stored()?.autoJoinOverride).toBeUndefined();
  });

  it("refuses to pin join on an internal call the owner does not organize", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting({ organizerSelf: false, invitedAttendees: [{ email: "a@a.test", responseStatus: "accepted", isOrgMember: true }] }));
    expect((await patch({ autoJoinOverride: "join" })).status).toBe(403);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
    // Skipping stays allowed: it only keeps the bot out.
    expect((await patch({ autoJoinOverride: "skip" })).status).toBe(200);
  });

  it("refuses anyone but the owner, managers included, and changes nothing", async () => {
    mocks.getMeeting.mockResolvedValue(meeting());
    mocks.getSessionCtx.mockResolvedValue(other);
    expect((await patch({ autoJoinOverride: "skip" })).status).toBe(403);
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({ autoJoinOverride: "skip" })).status).toBe(403);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("refuses once the meeting is no longer upcoming", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    for (const status of ["live", "done"]) {
      mocks.getMeeting.mockResolvedValue(meeting({ status }));
      expect((await patch({ autoJoinOverride: "skip" })).status).toBe(409);
    }
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });

  it("rejects a value outside join / skip / null", async () => {
    mocks.getSessionCtx.mockResolvedValue(owner);
    mocks.getMeeting.mockResolvedValue(meeting());
    expect((await patch({ autoJoinOverride: "never" })).status).toBe(400);
    expect(mocks.upsertMeeting).not.toHaveBeenCalled();
  });
});
