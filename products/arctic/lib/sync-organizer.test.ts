import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { UpcomingEvent } from "./calendar-shared";

vi.mock("server-only", () => ({}));
vi.stubEnv("AUTH_SECRET", "test-secret-for-calendar-tokens-0123456789");
const calendars = new Map<string, UpcomingEvent[]>();
vi.mock("./calendar-provider", () => ({
  withAccessToken: async (_conn: unknown, call: (token: string) => unknown) => call("token"),
  findMeetEventFor: async () => null,
  listUpcomingMeetEventsFor: async (conn: { userId: string }) => ({ events: calendars.get(conn.userId) ?? [], truncated: false }),
}));

/**
 * The organizer owns the call they record, even when it moved and a teammate's sync saw the move first. A
 * teammate's recording is never taken where the organizer's settings would leave the call unrecorded, or where
 * the teammate chose "Only you".
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const { syncOneConnection } = await import("./sync");

afterAll(() => testDb.drop());

const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const URL = "https://meet.google.com/aaa-bbbb-ccc";

/** `self` is the reader's own row. */
function event(reader: "ann" | "bob", start: string, guest: boolean): UpcomingEvent {
  const person = (who: string, isOrgMember = true) => ({
    email: isOrgMember ? `${who}@a.test` : `${who}@example.com`,
    self: who === reader,
    isOrgMember,
    responseStatus: "accepted" as const,
  });
  return {
    id: "ev1",
    title: "Weekly",
    meetingUrl: URL,
    start,
    end: new Date(Date.parse(start) + 3_600_000).toISOString(),
    status: "confirmed",
    organizer: { email: "ann@a.test", self: reader === "ann" },
    hasExternalGuest: guest,
    attendees: [person("ann"), person("bob"), ...(guest ? [person("guest", false)] : [])],
    organizerPrivate: false,
  } as UpcomingEvent;
}

const show = (start: string, guest = true) => {
  calendars.set("u_ann", [event("ann", start, guest)]);
  calendars.set("u_bob", [event("bob", start, guest)]);
};
const sync = async (userId: string) => syncOneConnection((await db.listSyncConnections()).find((c) => c.userId === userId)!);
const rows = async () =>
  [
    ...(await db.getDb()!<{ id: string; owner: string; start: string; status: string; visibility: string }[]>`
      select id, created_by as owner, started_at as start, status, visibility from meetings order by started_at`),
  ];

async function connect(userId: string, join: "all" | "none", share: "all" | null) {
  await db.upsertCalendarConnection({
    userId,
    orgId: "org_a",
    googleEmail: `${userId}@a.test`,
    refreshToken: "r",
    accessToken: null,
    tokenExpiry: null,
    autoJoinRule: join,
    lastSyncedAt: at(-60),
  } as Parameters<typeof db.upsertCalendarConnection>[0]);
  await db.setCalendarAutoJoinRule(userId, join);
  if (share) await db.setCalendarAutoShareRule(userId, share);
}

beforeEach(async () => {
  const sql = db.getDb()!;
  await sql`delete from meetings`;
  await sql`delete from calendar_connections`;
  await sql`delete from users`;
  await sql`delete from organizations`;
  await sql`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A')`;
  await sql`insert into users (id, email, org_id, role) values
    ('u_ann', 'ann@a.test', 'org_a', 'member'), ('u_bob', 'bob@a.test', 'org_a', 'member')`;
  await connect("u_ann", "all", "all");
  await connect("u_bob", "all", null);
});

it("gives the organizer a call with outside guests that moved after its first slot was over", async () => {
  const first = at(-30);
  show(first);
  await sync("u_ann");
  await db.getDb()!`update meetings set status = 'done', data = data || '{"status":"done"}'::jsonb`;

  const moved = at(60);
  show(moved);
  await sync("u_bob");
  expect(await rows()).toMatchObject([{ owner: "u_ann", status: "done" }, { owner: "u_bob", start: moved, visibility: "private" }]);
  await sync("u_ann");
  expect(await rows()).toMatchObject([
    { owner: "u_ann", start: first, status: "done" },
    { owner: "u_ann", start: moved, status: "upcoming", visibility: "org" },
  ]);
});

it("gives the organizer the call when it moves before its first slot, and leaves nothing to join at the old time", async () => {
  const first = at(60);
  show(first);
  await sync("u_ann");
  const moved = at(120);
  show(moved);
  // Ann's sync has stood still, so Bob's does not wait for it to move the row.
  await db.setCalendarLastSyncedAt("u_ann", at(-60));
  await sync("u_bob");
  await sync("u_ann");
  const settled = [
    { owner: "u_ann", start: first, status: "cancelled" },
    { owner: "u_ann", start: moved, status: "upcoming", visibility: "org" },
  ];
  expect(await rows()).toMatchObject(settled);
  await sync("u_bob");
  await sync("u_ann");
  expect(await rows()).toHaveLength(2);
  expect(await rows()).toMatchObject(settled);
});

it("leaves a call with outside guests with the teammate when the organizer records nothing", async () => {
  await db.setCalendarAutoJoinRule("u_ann", "none");
  show(at(60));
  await sync("u_bob");
  await sync("u_ann");
  expect(await rows()).toMatchObject([{ owner: "u_bob", status: "upcoming" }]);
});

it("never takes a meeting its teammate set to Only you", async () => {
  show(at(60));
  await sync("u_bob");
  await db.getDb()!`update meetings set data = data || '{"visibilitySource":"user"}'::jsonb`;
  await sync("u_ann");
  expect(await rows()).toMatchObject([{ owner: "u_bob", visibility: "private" }]);
});
