import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCalendars, type FakeAccount, type FakeEvent } from "../tests/fake-calendars";
import { besideMeetings, type OwnEvent } from "./calendar-items";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));
vi.stubEnv("AUTH_SECRET", "test-secret-for-calendar-tokens-0123456789");

/**
 * Their schedule shows everything their calendar has, even a call a colleague's private copy covers; it is
 * theirs alone; and of two copies of an event the last changed is shown.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const { syncOneConnection } = await import("./sync");
const { ownSchedule } = await import("./calendar-events");

const world = fakeCalendars();
vi.stubGlobal("fetch", world.fetch);
afterAll(() => testDb.drop());
const sql = db.getDb()!;
const BASE = Math.ceil(Date.now() / 60_000) * 60_000;
const at = (min: number) => new Date(BASE + min * 60_000).toISOString();
const HOUR = 60;
const DAY = 24 * HOUR;

async function connect(who: string, provider: "google" | "microsoft", events: FakeEvent[]): Promise<FakeAccount> {
  await sql`insert into users (id, email, org_id, role) values (${`u_${who}`}, ${`${who}@a.test`}, 'org_a', 'admin') on conflict do nothing`;
  await db.upsertCalendarConnection({
    userId: `u_${who}`,
    orgId: "org_a",
    provider,
    googleEmail: `${who}@a.test`,
    refreshToken: `r_${who}`,
    accessToken: `t_${who}`,
    tokenExpiry: new Date(Date.now() + 3_600_000).toISOString(),
    autoJoin: false,
    autoJoinRule: "none",
  });
  const account: FakeAccount = { events };
  world.accounts.set(`t_${who}`, account);
  return account;
}
const sync = async (who: string) => syncOneConnection((await db.listSyncConnections(`u_${who}`))[0]!);
const titles = async (who: string) => (await ownSchedule(`u_${who}`)).map((e) => e.title);

beforeEach(async () => {
  for (const table of ["meetings", "deleted_calendar_events", "calendar_connections", "users", "organizations"]) await sql.unsafe(`delete from ${table}`);
  await sql`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A')`;
  world.accounts.clear();
  world.pageSize.google = world.pageSize.microsoft = 250;
});

describe.each(["google", "microsoft"] as const)("%s", (provider) => {
  it("keeps every event of the calendar, and makes a meeting only of a call in the coming week", async () => {
    const account = await connect("ann", provider, [
      { id: "lunch", title: "Lunch", start: at(HOUR), link: null },
      { id: "trip", title: "Trip", start: `${at(2 * DAY).slice(0, 10)}T00:00:00.000Z`, minutes: 2 * DAY, allDay: true, link: null },
      { id: "call", title: "Call", start: at(3 * HOUR), private: true },
      { id: "later", title: "Later", start: at(30 * DAY) },
      { id: "no", title: "Said no", start: at(4 * HOUR), attendees: [{ email: "ann@a.test", self: true, response: "declined" }] },
    ]);
    await sync("ann");
    const events = await ownSchedule("u_ann");
    expect(events.map((e) => [e.title, e.isAllDay, e.private])).toEqual([["Lunch", false, false], ["Call", false, true], ["Trip", true, false], ["Later", false, false]]);
    const trip = events.find((e) => e.id === "trip")!;
    expect([trip.start, trip.end].map((d) => d.length)).toEqual([10, 10]);
    expect([...(await sql`select split_part(calendar_event_id, ':', 1) as id from meetings order by 1`)].map((r) => r.id)).toEqual(["call", "no"]);

    account.events = [{ id: "lunch", title: "Late lunch", start: at(2 * HOUR), link: null }];
    await sync("ann");
    expect(await titles("ann")).toEqual(["Late lunch"]);
  });

  it("keeps the copy the provider changed last, whichever read comes last", async () => {
    const account = await connect("ann", provider, [{ id: "e1", title: "New time", start: at(3 * HOUR), link: null, changed: "2026-12-20T10:00:05.000Z" }]);
    await sync("ann");
    account.events = [{ id: "e1", title: "Old time", start: at(HOUR), link: null, changed: "2026-12-20T10:00:00.000Z" }];
    await sync("ann");
    expect(await titles("ann")).toEqual(["New time"]);
    account.events = [{ id: "e1", title: "Newest", start: at(HOUR), link: null, changed: "2026-12-20T10:01:00.000Z" }];
    await sync("ann");
    expect(await titles("ann")).toEqual(["Newest"]);
  });

  it("shows a call to everybody on it, when a colleague's private copy is the one meeting", async () => {
    const event = { id: "e1", title: "Client call", start: at(HOUR) };
    await connect("ann", provider, [event]);
    await connect("bob", provider, [event]);
    await sync("ann");
    await sync("bob");
    const bobs = await db.listMeetings("org_a", "u_bob", "bob@a.test", "admin");
    expect(bobs).toEqual([]);
    expect(besideMeetings(await ownSchedule("u_bob"), bobs, "u_bob").items.map((i) => i.title)).toEqual(["Client call"]);
    const anns = await db.listMeetings("org_a", "u_ann", "ann@a.test", "admin");
    expect(besideMeetings(await ownSchedule("u_ann"), anns, "u_ann").items).toEqual([]);
  });

  it("takes nothing away on a read that was cut short", async () => {
    const account = await connect("ann", provider, [{ id: "e1", title: "Far", start: at(40 * DAY), link: null }]);
    await sync("ann");
    world.pageSize.google = world.pageSize.microsoft = 1;
    account.events = [...Array.from({ length: 9 }, (_, i) => ({ id: `n${i}`, title: `N${i}`, start: at((i + 1) * HOUR), link: null })), ...account.events];
    await sync("ann");
    expect(await titles("ann")).toContain("Far");
  });
});

it("is the person's alone, sealed in the database, and gone when they disconnect", async () => {
  await connect("ann", "google", [{ id: "e1", title: "Doctor", start: at(HOUR), link: null }]);
  await connect("bob", "google", []);
  await sync("ann");
  await sync("bob");
  expect(await titles("bob")).toEqual([]);
  expect(JSON.stringify([...(await sql`select * from calendar_events`)])).not.toContain("Doctor");
  await db.deleteCalendarConnection("u_ann");
  expect(await titles("ann")).toEqual([]);
});

it("does not bring back a call its owner deleted here", async () => {
  await connect("ann", "google", [{ id: "e1", title: "Call", start: at(HOUR) }]);
  await sync("ann");
  await sql`insert into deleted_calendar_events (owner_user_id, event_id, org_id, started_at, finished, join_slot_hash) values ('u_ann', 'e1', 'org_a', ${at(HOUR)}, false, 'x')`;
  expect(await titles("ann")).toEqual([]);
});

describe("beside the meetings", () => {
  const event = (over: Partial<OwnEvent> = {}): OwnEvent => ({ id: "e1", title: "Call", start: at(HOUR), end: at(2 * HOUR), isAllDay: false, private: false, mine: true, guests: [], meetingUrl: "https://meet.google.com/x", ...over });
  const meeting = (over: Partial<Meeting> = {}) => ({ id: "m1", createdBy: "u_ann", calendarEventId: `e1:${at(HOUR)}`, startedAt: at(HOUR), status: "upcoming", meetingUrl: "https://meet.google.com/x", ...over }) as Meeting;

  it("shows an event once: as its meeting, a colleague's shared one included", () => {
    expect(besideMeetings([event()], [meeting()], "u_ann").items).toEqual([]);
    expect(besideMeetings([event({ id: "other" })], [meeting({ createdBy: "u_bob" })], "u_ann").items).toEqual([]);
    expect(besideMeetings([event({ start: at(5 * HOUR) })], [meeting({ status: "done" })], "u_ann").items).toHaveLength(1);
  });

  it("replaces a meeting that reads cancelled although the event stands", () => {
    const { items, replaced } = besideMeetings([event()], [meeting({ status: "cancelled" })], "u_ann");
    expect([items.length, [...replaced]]).toEqual([1, ["m1"]]);
  });

  it("puts an event of three days on each of them, at the reader's own midnight", () => {
    const { items } = besideMeetings([event({ isAllDay: true, start: "2026-12-30", end: "2027-01-02", meetingUrl: undefined })], [], "u_ann");
    expect(items.map((i) => i.startedAt)).toEqual([new Date(2026, 11, 30), new Date(2026, 11, 31), new Date(2027, 0, 1)].map((d) => d.toISOString()));
  });
});
