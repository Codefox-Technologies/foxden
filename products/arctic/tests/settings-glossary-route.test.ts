import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The meeting-glossary endpoint at its HTTP boundary: every member reads it,
 * only an admin writes it, and a refused write changes nothing. `getDb` is
 * stubbed to null so lib/glossary-store.ts uses its process-Map fallback, and
 * `getMeeting`/`getOrgRecord` are stubbed so ?meetingId= can be exercised
 * without a database.
 */

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  getMeeting: vi.fn(),
  getOrgRecord: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/db", () => ({ getDb: () => null, getMeeting: mocks.getMeeting }));
vi.mock("@/lib/tenancy", () => ({ getOrgRecord: mocks.getOrgRecord }));

const { GET, PUT } = await import("@/app/api/settings/glossary/route");

const admin = { userId: "u_1", orgId: "org_g", role: "admin" as const, email: "boss@g.test" };
const member = { userId: "u_2", orgId: "org_g", role: "member" as const, email: "dev@g.test" };

const put = (body: unknown) =>
  PUT(
    new Request("http://app.test/api/settings/glossary", {
      method: "PUT",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const get = (query = "") => GET(new Request(`http://app.test/api/settings/glossary${query}`));

/** The entries without the stats the read now carries. */
const plain = (entries: Array<Record<string, unknown>>) =>
  entries.map(({ term, soundsLike, note }) => ({ term, soundsLike, note }));

beforeEach(() => {
  mocks.getSessionCtx.mockReset();
  mocks.getMeeting.mockReset();
  mocks.getOrgRecord.mockReset();
});

describe("/api/settings/glossary", () => {
  it("refuses a caller with no session, to read or write", async () => {
    mocks.getSessionCtx.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
    expect((await put({ entries: [] })).status).toBe(401);
  });

  it("lets a manager create, update and delete terms", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    let res = await put({ entries: [{ term: "Codefox", soundsLike: ["code fox"] }, { term: "Zoltan", note: "CTO" }] });
    expect(res.status).toBe(200);
    let body = await res.json();
    expect(plain(body.entries)).toEqual([
      { term: "Codefox", soundsLike: ["code fox"], note: null },
      { term: "Zoltan", soundsLike: [], note: "CTO" },
    ]);
    expect(body.updatedBy).toBe("boss@g.test");

    res = await put({ entries: [{ term: "Codefox", soundsLike: ["code fox", "codefocks"] }] });
    body = await res.json();
    expect(plain(body.entries)).toEqual([{ term: "Codefox", soundsLike: ["code fox", "codefocks"], note: null }]);

    body = await (await get()).json();
    expect(body.canEdit).toBe(true);
    expect(body.entries).toHaveLength(1);

    expect((await put({ entries: [] })).status).toBe(200);
    expect((await (await get()).json()).entries).toEqual([]);
  });

  it("lets a member read, says they may not write, and refuses their write", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    await put({ entries: [{ term: "Codefox", soundsLike: ["code fox"] }] });

    mocks.getSessionCtx.mockResolvedValue(member);
    const read = await (await get()).json();
    expect(read.canEdit).toBe(false);
    expect(plain(read.entries)).toEqual([{ term: "Codefox", soundsLike: ["code fox"], note: null }]);
    expect(read.limits.termMax).toBeGreaterThan(0);

    const res = await put({ entries: [] });
    expect(res.status).toBe(403);
    expect((await (await get()).json()).entries).toHaveLength(1);
  });

  it("refuses an invalid list without writing any of it", async () => {
    mocks.getSessionCtx.mockResolvedValue({ ...admin, orgId: "org_refused" });
    expect((await put("not json")).status).toBe(400);
    expect((await put({ entries: [{ term: "A" }, { term: "a" }] })).status).toBe(400);
    expect((await put({ entries: [{ term: "Ok" }, { term: "" }] })).status).toBe(400);
    expect((await (await get()).json()).entries).toEqual([]);
  });

  it("keeps one org's glossary out of another's", async () => {
    mocks.getSessionCtx.mockResolvedValue({ ...admin, orgId: "org_other" });
    expect((await (await get()).json()).entries).toEqual([]);
  });

  describe("?meetingId= the meeting's own derived terms", () => {
    const meeting = {
      id: "m_1",
      orgId: "org_g",
      title: "Acme kickoff",
      participants: ["Maya Chen"],
      invitedAttendees: [
        { email: "zoltan@g.test", displayName: "Zoltan Fejes", responseStatus: "accepted", isOrgMember: true },
      ],
      speakerNames: { spk_1: "Maya Chen" },
      detectedParticipants: [],
    };

    beforeEach(async () => {
      // One curated entry, whatever earlier tests left in the store.
      mocks.getSessionCtx.mockResolvedValue(admin);
      await put({ entries: [{ term: "Codefox", soundsLike: ["code fox"] }] });
    });

    it("appends the meeting's derived names behind the curated ones", async () => {
      mocks.getSessionCtx.mockResolvedValue(member);
      mocks.getMeeting.mockResolvedValue(meeting);
      mocks.getOrgRecord.mockResolvedValue({ name: "Codefox", domain: "g.test" });
      const body = await (await get("?meetingId=m_1")).json();
      // Maya/Chen rank first: the roster and the speaker rename both had them.
      expect(plain(body.entries)).toEqual([
        { term: "Codefox", soundsLike: ["code fox"], note: null },
        { term: "Maya", soundsLike: [], note: null },
        { term: "Chen", soundsLike: [], note: null },
        { term: "Zoltan", soundsLike: [], note: null },
        { term: "Fejes", soundsLike: [], note: null },
        { term: "Acme", soundsLike: [], note: null },
      ]);
      // Derived entries are unstored: zero sightings, and provenance says meeting.
      const auto = body.entries.slice(1);
      for (const e of auto) {
        expect(e.source).toBe("meeting");
        expect(e.stats).toEqual({ meetings: 0, hits: 0, lastSeenAt: null });
      }
    });

    it("returns the curated list alone for a meeting the caller cannot see", async () => {
      mocks.getSessionCtx.mockResolvedValue(member);
      mocks.getMeeting.mockResolvedValue(null);
      const body = await (await get("?meetingId=m_secret")).json();
      expect(plain(body.entries)).toEqual([{ term: "Codefox", soundsLike: ["code fox"], note: null }]);
    });

    it("reads the org name best-effort: a failed read costs only that term", async () => {
      mocks.getSessionCtx.mockResolvedValue(member);
      mocks.getMeeting.mockResolvedValue(meeting);
      mocks.getOrgRecord.mockRejectedValue(new Error("db down"));
      const body = await (await get("?meetingId=m_1")).json();
      const terms = body.entries.map((e: { term: string }) => e.term);
      // The curated entry survives, appears once, and the meeting's names still derive.
      expect(terms.filter((t: string) => t === "Codefox")).toHaveLength(1);
      expect(terms).toContain("Zoltan");
      expect(terms).toContain("Acme");
    });

    it("asks for no meeting without the parameter", async () => {
      mocks.getSessionCtx.mockResolvedValue(member);
      await get();
      expect(mocks.getMeeting).not.toHaveBeenCalled();
    });
  });
});
