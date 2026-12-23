import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { createTestDatabase } from "../tests/pg";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));

/**
 * The Owner in Foxden Admin may not read an "Only you" meeting, so its title must not leave; the link's token
 * never leaves; a stop removes the link and is kept in the activity log.
 */

const testDb = await createTestDatabase();
process.env.AUTH_SECRET = "outside-shares-test-secret-0123456789abcdef";
const db = await import("./db");
await db.applySchema();
const { createMeetingLink, resolveMeetingLink } = await import("./meeting-links");
const { readOutsideShares, stopOutsideShare } = await import("./outside-shares");
const raw = db.getDb()!;

const ORG = "org_example_test";
const by = { email: "owner@example.test", name: "Olu Owner" };

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id, orgId: ORG, createdBy: "u_owner", botId: `bot_${id}`, visibility: "org", title: "Quarterly review", platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij", startedAt: "2026-11-04T10:00:00.000Z", durationSec: 1800, status: "done",
    participants: [], invitedAttendees: [], rawNotes: "", enhancedNotes: "", transcript: [], summary: null, ...over,
  };
}

beforeEach(async () => {
  await raw`delete from activity_log`;
  await raw`delete from meetings`;
  await raw`delete from users`;
  await raw`delete from organizations`;
  await raw`insert into organizations (id, domain, name) values (${ORG}, 'example.test', 'Example')`;
  await raw`insert into users (id, email, name, org_id) values ('u_owner', 'owner@example.test', 'Olu Owner', ${ORG})`;
});

afterAll(() => testDb.drop());

it("lists live links, names no private meeting, and never carries a token", async () => {
  await db.upsertMeeting(meeting("m_open"));
  await db.upsertMeeting(meeting("m_private", { visibility: "private", title: "Settlement call" }));
  await db.upsertMeeting(meeting("m_expired", { title: "Long ago" }));
  await db.upsertMeeting(meeting("m_unshared", { title: "Never shared" }));
  const open = await createMeetingLink("m_open", "u_owner", "2099-01-01T00:00:00.000Z");
  const hidden = await createMeetingLink("m_private", "u_owner", null);
  await createMeetingLink("m_expired", "u_owner", "2020-01-01T00:00:00.000Z");

  const read = await readOutsideShares(2_000);
  expect(read.total).toBe(2);
  expect(read.entries.map((entry) => entry.id).sort()).toEqual(["m_open", "m_private"]);
  expect(read.entries.find((entry) => entry.id === "m_open")).toMatchObject({ kind: "meeting_link", title: "Quarterly review", sharedBy: "Olu Owner", people: null, until: "2099-01-01T00:00:00.000Z", manage: "/?meeting=m_open" });
  expect(read.entries.find((entry) => entry.id === "m_private")).toMatchObject({ title: null, manage: null, until: null });
  const sent = JSON.stringify(read);
  for (const secret of ["Settlement call", open!.token, hidden!.token]) expect(sent).not.toContain(secret);
});

it("stops a private meeting's link too, once, and keeps it in the activity log under the Owner", async () => {
  await db.upsertMeeting(meeting("m_private", { visibility: "private" }));
  const link = await createMeetingLink("m_private", "u_owner", null);
  expect(await resolveMeetingLink(link!.token)).not.toBeNull();

  expect(await stopOutsideShare({ v: 1, app: "recall", kind: "meeting_link", id: "m_private", by })).toBe("stopped");
  expect(await resolveMeetingLink(link!.token)).toBeNull();
  // A second press, a meeting never shared and a kind that is not Arctic's change nothing and log nothing.
  expect(await stopOutsideShare({ v: 1, app: "recall", kind: "meeting_link", id: "m_private", by })).toBe("already");
  expect(await stopOutsideShare({ v: 1, app: "recall", kind: "meeting_link", id: "m_nobody", by })).toBe("already");
  expect(await stopOutsideShare({ v: 1, app: "recall", kind: "room", id: "m_private", by })).toBe("refused");
  expect([...(await raw`select actor_id, action, subject_id from activity_log`)]).toEqual([{ actor_id: "u_owner", action: "meeting.link_stopped", subject_id: "m_private" }]);
  expect([...(await raw`select id from meetings`)]).toEqual([{ id: "m_private" }]);
});

it("records a stop by an Owner with no Arctic account as nobody's", async () => {
  await db.upsertMeeting(meeting("m_open"));
  await createMeetingLink("m_open", "u_owner", null);
  expect(await stopOutsideShare({ v: 1, app: "recall", kind: "meeting_link", id: "m_open", by: { email: "elsewhere@example.test", name: null } })).toBe("stopped");
  expect([...(await raw`select actor_id, action from activity_log`)]).toEqual([{ actor_id: null, action: "meeting.link_stopped" }]);
});
