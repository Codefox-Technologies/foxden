import { afterAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../tests/pg";
import type { Meeting, MeetingVisibility } from "./types";

vi.mock("server-only", () => ({}));

/**
 * The sharing ladder, exercised against a real Postgres database rather than
 * the in-memory fallback.
 *
 * Why against the database: the visibility rule exists twice by construction —
 * once as `canViewMeeting` (pure TypeScript, used by the no-database path) and
 * once as a where-clause shared by four queries. The pure
 * one is covered by the shared package's own tests. What is only reachable
 * here is whether the SQL agrees with it, and that is exactly the half that
 * can silently rot: an admin flag bound with the wrong polarity still runs, it
 * just answers the wrong question.
 *
 * Every case therefore asserts the same fact through BOTH doors — the list
 * query and the single-row read — because they are separate strings.
 */

const testDb = await createTestDatabase();
const previousAuthSecret = process.env.AUTH_SECRET;
process.env.AUTH_SECRET ??= "recall-db-visibility-test-secret";

const {
  applySchema,
  canViewMeetingById,
  getMeeting,
  getMeetingAccessById,
  listMeetings,
  upsertMeeting,
} = await import("./db");

await applySchema();

const ORG = "org_1";
const OWNER = "u_owner";
const ADMIN = "u_admin";
const MEMBER = "u_member";
const OWNER_EMAIL = "owner@acme.test";
const ADMIN_EMAIL = "admin@acme.test";
const MEMBER_EMAIL = "member@acme.test";
const GUEST_EMAIL = "guest@other.test";

function meeting(id: string, visibility: MeetingVisibility | undefined): Meeting {
  return {
    id,
    orgId: ORG,
    createdBy: OWNER,
    botId: `bot_${id}`,
    visibility,
    title: `Meeting ${id}`,
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    startedAt: "2026-08-24T10:00:00.000Z",
    durationSec: 0,
    status: "done",
    participants: [],
    // The guest is on the invite but is nobody's colleague — the participant
    // arm of the predicate is the only thing that can let them in.
    invitedAttendees: [
      { email: GUEST_EMAIL, displayName: "Guest", responseStatus: "accepted", isOrgMember: false },
    ],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
  };
}

const M_ORG = "mtg_org";
const M_ADMINS = "mtg_admins";
const M_PRIVATE = "mtg_private";
const M_LEGACY = "mtg_legacy";

await upsertMeeting(meeting(M_ORG, "org"));
await upsertMeeting(meeting(M_ADMINS, "admins"));
await upsertMeeting(meeting(M_PRIVATE, "private"));
// A row from before the column carried a level. `upsertMeeting` writes the
// column as "org" when the field is unset, which IS the legacy reading — the
// point of the row is that the two agree.
await upsertMeeting(meeting(M_LEGACY, undefined));

afterAll(async () => {
  await testDb.drop();
  if (previousAuthSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousAuthSecret;
});

type Who = { id: string; email: string; role: "admin" | "member" };
const owner: Who = { id: OWNER, email: OWNER_EMAIL, role: "member" };
const admin: Who = { id: ADMIN, email: ADMIN_EMAIL, role: "admin" };
const member: Who = { id: MEMBER, email: MEMBER_EMAIL, role: "member" };
const guest: Who = { id: "u_guest", email: GUEST_EMAIL, role: "member" };

async function visibleIds(who: Who): Promise<string[]> {
  const rows = await listMeetings(ORG, who.id, who.email, who.role);
  return rows.map((m) => m.id).sort();
}

describe("the ladder, through the list query", () => {
  it("shows a member everything shared with members, and nothing above it", async () => {
    expect(await visibleIds(member)).toEqual([M_LEGACY, M_ORG]);
  });

  it("shows an admin the admins rung as well — but never a private meeting", async () => {
    // The whole point of the middle rung, and the whole point of the top one.
    expect(await visibleIds(admin)).toEqual([M_ADMINS, M_LEGACY, M_ORG]);
    expect(await visibleIds(admin)).not.toContain(M_PRIVATE);
  });

  it("shows the owner every one of their own meetings", async () => {
    expect(await visibleIds(owner)).toEqual([M_ADMINS, M_LEGACY, M_ORG, M_PRIVATE]);
  });

  it("shows a named participant the private meeting they are party to", async () => {
    // A guest with no account in the org still reaches the rows they are on.
    expect(await visibleIds(guest)).toEqual([M_ADMINS, M_LEGACY, M_ORG, M_PRIVATE]);
  });
});

describe("the ladder, through the single-row reads", () => {
  // Three separate queries share one where-clause. Asserting only getMeeting
  // would leave the other two free to drift.
  const doors = [
    ["getMeeting", async (id: string, w: Who) => (await getMeeting(id, ORG, w.id, w.email, w.role)) !== null],
    ["canViewMeetingById", (id: string, w: Who) => canViewMeetingById(id, ORG, w.id, w.email, w.role)],
    ["getMeetingAccessById", async (id: string, w: Who) => (await getMeetingAccessById(id, ORG, w.id, w.email, w.role)) !== null],
  ] as const;

  const matrix: Array<[string, Who, string, boolean]> = [
    [M_ORG, member, "member", true],
    [M_ORG, admin, "admin", true],
    [M_ADMINS, member, "member", false],
    [M_ADMINS, admin, "admin", true],
    [M_ADMINS, owner, "owner", true],
    [M_PRIVATE, member, "member", false],
    [M_PRIVATE, admin, "admin", false],
    [M_PRIVATE, owner, "owner", true],
    [M_PRIVATE, guest, "participant", true],
    [M_LEGACY, member, "member", true],
  ];

  for (const [door, ask] of doors) {
    for (const [id, who, label, expected] of matrix) {
      it(`${door}: ${label} on ${id} → ${expected}`, async () => {
        expect(await ask(id, who)).toBe(expected);
      });
    }
  }
});

describe("the promise the middle rung depends on", () => {
  it("gives a manager no way to reach a private meeting through any door", async () => {
    // Stated once more on its own, because every other assertion in this file
    // could be edited into agreement with a broken implementation and this one
    // is the reason the feature is safe to offer at all.
    expect(await getMeeting(M_PRIVATE, ORG, ADMIN, ADMIN_EMAIL, "admin")).toBeNull();
    expect(await canViewMeetingById(M_PRIVATE, ORG, ADMIN, ADMIN_EMAIL, "admin")).toBe(false);
    expect(await getMeetingAccessById(M_PRIVATE, ORG, ADMIN, ADMIN_EMAIL, "admin")).toBeNull();
    expect(await visibleIds(admin)).not.toContain(M_PRIVATE);
  });

  it("keeps an omitted role at the member reading, never the manager one", async () => {
    // Fail-closed by omission: a call site not yet told the viewer's role must
    // not be able to widen access by forgetting to pass it.
    expect(await canViewMeetingById(M_ADMINS, ORG, ADMIN, ADMIN_EMAIL)).toBe(false);
    expect(await canViewMeetingById(M_ADMINS, ORG, ADMIN, ADMIN_EMAIL, "admin")).toBe(true);
  });

  it("never lets a cross-org viewer through, at any level or role", async () => {
    for (const id of [M_ORG, M_ADMINS, M_PRIVATE, M_LEGACY]) {
      expect(await canViewMeetingById(id, "org_other", ADMIN, ADMIN_EMAIL, "admin")).toBe(false);
    }
  });
});
