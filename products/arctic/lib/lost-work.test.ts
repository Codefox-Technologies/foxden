import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));
vi.stubEnv("AUTH_SECRET", "test-secret-for-lost-work-0123456789abcdef");

let refuse = false;
const mailed: string[] = [];
vi.mock("./email", async (original) => ({
  ...(await original<typeof import("./email")>()),
  emailConfigured: () => true,
  sendMeetingShareEmail: async (p: { recipients: string[] }) => {
    if (refuse) return { error: "rate limited" };
    mailed.push(...p.recipients);
    return { id: "mail_1", count: p.recipients.length };
  },
}));
vi.mock("./crm-notify", async (original) => ({
  ...(await original<typeof import("./crm-notify")>()),
  sendCrmEvent: async () => ({ status: "failed", reason: "down" }),
}));

/**
 * A refused recap is sent later and once, notes a restart cut short are written, and what is given up on is
 * told to the person it was for.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const { sendMeetingRecaps, retryRecaps } = await import("./recap-email");
const { finishInterruptedMeetings } = await import("./bot-reaper");
const { notifyBotsLost } = await import("./notifications");
const { drainBookingLeads, requeueFailedBookingLeads } = await import("./booking");
const sql = db.getDb()!;

afterAll(() => testDb.drop());

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const meeting = (id: string, over: Partial<Meeting> = {}): Meeting =>
  ({
    id,
    orgId: "org_a",
    createdBy: "u_ann",
    visibility: "org",
    title: `Call ${id}`,
    platform: "meet",
    meetingUrl: `https://meet.google.com/${id}`,
    botId: `bot_${id}`,
    startedAt: ago(60),
    durationSec: 1800,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  }) as Meeting;

const notices = async () => (await sql<{ title: string }[]>`select title from inbox_notices where user_id = 'u_ann' order by title`).map((n) => n.title);

beforeEach(async () => {
  refuse = false;
  mailed.length = 0;
  for (const t of ["inbox_notices", "meeting_recap_sends", "bookings", "transcript_segments", "meetings", "users", "organizations"]) await sql`delete from ${sql(t)}`;
  await sql`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A')`;
  await sql`insert into users (id, email, org_id, role, recap_email) values ('u_ann', 'ann@a.test', 'org_a', 'member', true), ('u_bob', 'bob@a.test', 'org_a', 'member', false)`;
});

it("sends a refused recap later, once, and to nobody who was not owed it", async () => {
  const m = meeting("m1", { summary: { overview: "Agreed.", actionItems: [], decisions: [] } as unknown as Meeting["summary"], enhancedNotes: "Notes" });
  await db.upsertMeeting(m);
  refuse = true;
  expect(await sendMeetingRecaps(m)).toMatchObject({ failed: 1, sent: 0 });
  refuse = false;
  expect(await retryRecaps()).toMatchObject({ sent: 0 });
  // Ann's setting now also sends to invitees, but Bob was not owed this one.
  await sql`update users set recap_invitees = true where id = 'u_ann'`;
  await db.upsertMeeting({ ...m, invitedAttendees: [{ email: "bob@a.test", isOrgMember: true }] as Meeting["invitedAttendees"] });
  const later = new Date(Date.now() + 20 * 60_000);
  expect(await retryRecaps(later)).toMatchObject({ sent: 1 });
  expect(await retryRecaps(new Date(later.getTime() + 6 * 3_600_000))).toMatchObject({ sent: 0 });
  expect(mailed).toEqual(["ann@a.test"]);
});

it("finds a meeting whose end was claimed and whose notes were never started, and no other", async () => {
  const claimed = (id: string) => sql`update meetings set finished_bot_id = bot_id where id = ${id}`;
  await db.upsertMeeting(meeting("lost"));
  await db.upsertMeeting(meeting("written", { enhancedNotes: "Notes" }));
  await db.upsertMeeting(meeting("failed", { enhancement: { state: "failed", updatedAt: ago(1) } }));
  await db.upsertMeeting(meeting("draining"));
  await db.upsertMeeting(meeting("old", { startedAt: ago(3 * 24 * 60) }));
  for (const id of ["lost", "written", "failed", "old"]) await claimed(id);
  expect(await db.listMeetingsWithoutTheirEnd(ago(24 * 60))).toEqual(["lost"]);
  // Nothing was said in it, so there are no notes to start, and it does not throw.
  expect(await finishInterruptedMeetings()).toBe(0);
});

it("tells the owner when a sweep gives up on the notetaker, and says it stopped when it had heard something", async () => {
  await db.upsertMeeting(meeting("silent", { status: "in_call", startedAt: ago(5 * 60) }));
  await db.upsertMeeting(meeting("spoken", { status: "in_call", startedAt: ago(9 * 60), botId: "bot_spoken" }));
  await db.appendTranscriptSegment("bot_spoken", { id: "s1", t: 1, speaker: "Ann", text: "Hello" });
  await sql`update transcript_segments set created_at = now() - interval '8 hours'`;
  await notifyBotsLost(await db.markStuckMeetingsFailed());
  expect(await notices()).toEqual(["The notetaker couldn't join Call silent", "The notetaker stopped during Call spoken"]);

  await db.upsertMeeting(meeting("claimed", { status: "upcoming", botId: "pending:1" }));
  const reaped = await db.reapStaleDispatchClaims(ago(10));
  expect(reaped).toMatchObject([{ id: "claimed", createdBy: "u_ann", spoken: false }]);
});

it("keeps trying a booking's lead for days, then tells the host, and can be asked again", async () => {
  await sql`
    insert into bookings (id, user_id, org_id, title, starts_at, ends_at, guest_name, guest_email, status, cancel_token_hash, crm_state, crm_next_attempt_at)
    values ('b1', 'u_ann', 'org_a', 'Intro call', ${ago(-600)}, ${ago(-630)}, 'Guest', 'guest@example.com', 'confirmed', 'h1', 'pending', ${ago(1)})`;
  let now = new Date();
  const first = now.getTime();
  for (let i = 0; i < 40; i++) {
    const [row] = await sql<{ crm_state: string; crm_next_attempt_at: string | null }[]>`select crm_state, crm_next_attempt_at from bookings`;
    if (row!.crm_state === "failed") break;
    now = new Date(Math.max(now.getTime(), Date.parse(row!.crm_next_attempt_at!)));
    await drainBookingLeads(now);
  }
  expect((now.getTime() - first) / 86_400_000).toBeGreaterThan(3);
  expect(await notices()).toEqual(["A booking of Intro call did not reach the CRM"]);
  expect(await requeueFailedBookingLeads(null)).toBe(1);
  expect(await sql`select crm_state, crm_attempts from bookings`).toMatchObject([{ crm_state: "pending", crm_attempts: 0 }]);
});
