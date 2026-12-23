import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { CalendarEvent } from "./calendar-shared";

vi.mock("server-only", () => ({}));
vi.stubEnv("AUTH_SECRET", "test-secret-for-calendar-tokens-0123456789");

/** Only theirs, and a free time is really free. */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const { saveOwnEvents } = await import("./calendar-events");
const { calendarToolset } = await import("./mcp-calendar");
afterAll(() => testDb.drop());
const sql = db.getDb()!;

/** At least a week away, so working hours are the same whenever this runs. */
const monday = (() => {
  const d = new Date(Date.now() + 7 * 86_400_000);
  d.setUTCHours(0, 0, 0, 0);
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
})();
const on = (hour: number) => new Date(monday + hour * 3_600_000).toISOString();
const day = (n: number) => on(24 * n).slice(0, 10);
const event = (id: string, start: string, end: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id, title: id, start, end, htmlLink: "", organizer: { email: "", self: false }, attendees: [], isAllDay: start.length === 10, status: "confirmed", busy: true, private: false, ...over,
});
const call = async (who: string, name: string, args: Record<string, unknown>) => {
  const tool = calendarToolset.find((t) => t.def.name === name)!;
  const result = await tool.handler({ userId: `u_${who}`, orgId: "org_a", role: "admin", email: `${who}@a.test` } as Parameters<typeof tool.handler>[0], args);
  const text = result.content.map((c) => ("text" in c ? c.text : "")).join("\n");
  return { error: result.isError === true, text, json: result.isError ? null : JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) };
};

beforeEach(async () => {
  for (const table of ["calendar_connections", "users", "organizations"]) await sql.unsafe(`delete from ${table}`);
  await sql`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A')`;
  for (const who of ["ann", "bob", "eve"]) await sql`insert into users (id, email, org_id, role) values (${`u_${who}`}, ${`${who}@a.test`}, 'org_a', 'admin')`;
  for (const who of ["ann", "bob"]) {
    await db.upsertCalendarConnection({ userId: `u_${who}`, orgId: "org_a", googleEmail: `${who}@a.test`, refreshToken: "r", accessToken: null, tokenExpiry: null, autoJoin: false });
  }
  const guest = (email: string, self = false, responseStatus: "accepted" | "declined" = "accepted") => ({ email, self, isOrgMember: false, responseStatus });
  await saveOwnEvents("u_ann", {
    readAt: Date.now(), from: 0, truncated: false, truncatedPast: false,
    events: [
      event("review", on(9), on(12), { attendees: [guest("dana@example.com")] }),
      event("lunch", on(12), on(13), { busy: false }),
      event("said no", on(14), on(15), { attendees: [guest("ann@a.test", true, "declined")] }),
      event("day off", day(1), day(2)),
      event("birthday", day(2), day(3), { busy: false }),
    ],
  });
});

it("lists the caller's own events in a window, by guest too, and nobody else's", async () => {
  const window = { from: on(0), to: on(24) };
  expect((await call("ann", "list_my_events", window)).json.events.map((e: { title: string }) => e.title)).toEqual(["review", "lunch"]);
  expect((await call("ann", "list_my_events", { ...window, guest: "Dana@example.com" })).json.events).toHaveLength(1);
  expect(await call("ann", "list_my_events", { ...window, limit: 1 })).toMatchObject({ json: { more: 1 } });
  expect((await call("bob", "list_my_events", window)).json.events).toEqual([]);
  expect(await call("eve", "list_my_events", window)).toMatchObject({ error: true, text: expect.stringContaining("connect_calendar") });
});

it("finds the hours that are free: beside what is busy, not beside what is free or was declined", async () => {
  const ask = (from: number, to: number, over = {}) => call("ann", "find_free_time", { from: on(from), to: on(to), minutes: 60, time_zone: "UTC", ...over });
  const starts = (await ask(0, 24)).json.free_starts as string[];
  expect([starts[0], starts.at(-1), starts.includes(on(14))]).toEqual([on(12), on(16), true]);
  // The day off, then the birthday.
  expect((await ask(24, 48)).json.free_starts).toEqual([]);
  expect((await ask(48, 72)).json.free_starts[0]).toBe(on(48 + 9));
  expect((await call("bob", "find_free_time", { from: on(0), to: on(24), minutes: 60, time_zone: "UTC" })).json.free_starts[0]).toBe(on(9));
});

it("says what is wrong with an ask instead of answering an empty week", async () => {
  for (const args of [{ from: "soon" }, { from: on(5), to: on(4) }, { from: on(0), to: on(24 * 90) }]) expect((await call("ann", "list_my_events", args)).error).toBe(true);
  for (const args of [{}, { time_zone: "Mars/Base" }, { time_zone: "UTC", minutes: 0 }, { time_zone: "UTC", hours: { mon: [["9", "17"]] } }]) expect((await call("ann", "find_free_time", args)).error).toBe(true);
});

it("says when the calendar stopped syncing", async () => {
  await db.markCalendarNeedsReconnect("u_ann");
  expect((await call("ann", "list_my_events", { from: on(0), to: on(24) })).json.warning).toContain("out of date");
});
