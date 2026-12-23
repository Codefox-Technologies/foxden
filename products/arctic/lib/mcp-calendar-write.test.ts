import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCalendars, type FakeAccount } from "../tests/fake-calendars";

vi.mock("server-only", () => ({}));
vi.stubEnv("AUTH_SECRET", "test-secret-for-calendar-tokens-0123456789");
for (const key of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"]) vi.stubEnv(key, "test");

/**
 * Only with the permission to write, only an event the person made, and no claim that nothing happened when
 * nobody knows.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const { calendarWriteToolset } = await import("./mcp-calendar-write");

const world = fakeCalendars();
vi.stubGlobal("fetch", world.fetch);
afterAll(() => testDb.drop());
const sql = db.getDb()!;
const BASE = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
const at = (hours: number) => new Date(BASE + hours * 3_600_000).toISOString();
const SCOPES = {
  google: { read: ["https://www.googleapis.com/auth/calendar.events.readonly"], write: ["https://www.googleapis.com/auth/calendar.events"] },
  microsoft: { read: ["Calendars.Read"], write: ["Calendars.ReadWrite"] },
};
let account: FakeAccount;

async function connect(provider: "google" | "microsoft", access: "read" | "write" = "write") {
  await db.upsertCalendarConnection({
    userId: "u_ann", orgId: "org_a", provider, googleEmail: "ann@a.test", refreshToken: "r", accessToken: "t",
    tokenExpiry: at(1), autoJoin: false, grantedScopes: SCOPES[provider][access],
  });
  account = { events: [] };
  world.accounts.set("t", account);
}
async function call(name: string, args: Record<string, unknown>) {
  const tool = calendarWriteToolset.find((t) => t.def.name === name)!;
  const result = await tool.handler({ userId: "u_ann", orgId: "org_a", role: "member", email: "ann@a.test" } as Parameters<typeof tool.handler>[0], args);
  const text = result.content.map((c) => ("text" in c ? c.text : "")).join("\n");
  return result.isError ? { error: text } : { ok: JSON.parse(text) };
}

beforeEach(async () => {
  for (const table of ["bookings", "calendar_connections", "users", "organizations"]) await sql.unsafe(`delete from ${table}`);
  await sql`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A')`;
  await sql`insert into users (id, email, org_id, role) values ('u_ann', 'ann@a.test', 'org_a', 'member')`;
  world.accounts.clear();
  world.writes.length = world.calls.length = 0;
});

describe.each(["google", "microsoft"] as const)("%s", (provider) => {
  beforeEach(() => connect(provider));

  it("adds an event, with guests and a video link when somebody is invited", async () => {
    const alone = await call("add_event", { title: "Write the plan", start: at(3) });
    expect(alone.ok).toMatchObject({ start: at(3), minutes: 30, meeting_url: null, invited: [] });
    const met = await call("add_event", { title: "Kick-off", start: at(5), minutes: 45, guests: ["Dana@example.com", "dana@example.com"], location: "Room 4" });
    expect(met.ok).toMatchObject({ invited: ["dana@example.com"], meeting_url: expect.stringContaining("https://") });
    const guests = provider === "google" ? [{ email: "dana@example.com" }] : [{ emailAddress: { address: "dana@example.com" } }];
    expect(world.writes[1]).toMatchObject({ attendees: guests });
    expect(account.events.map((e) => [e.title, e.start, e.minutes])).toEqual([["Write the plan", at(3), 30], ["Kick-off", at(5), 45]]);
  });

  it("moves an event and keeps its length, or changes only its title", async () => {
    account.events = [{ id: "e1", title: "Call", start: at(3), minutes: 50, organizer: { email: "ann@a.test", self: true } }];
    expect((await call("change_event", { event_id: "e1", start: at(6) })).ok).toMatchObject({ start: at(6) });
    expect(account.events[0]).toMatchObject({ start: at(6), minutes: 50 });
    if (provider === "google") expect(world.writes[0]).toMatchObject({ sendUpdates: "all" });
    await call("change_event", { event_id: "e1", title: "Planning" });
    expect(world.writes[1]).not.toHaveProperty("start");
    expect(account.events[0]).toMatchObject({ title: "Planning", start: at(6), minutes: 50 });
  });

  it("cancels an event of theirs, and touches nobody else's", async () => {
    account.events = [
      { id: "mine", start: at(3), organizer: { email: "ann@a.test", self: true } },
      { id: "theirs", start: at(4), organizer: { email: "dana@example.com" } },
    ];
    expect((await call("cancel_event", { event_id: "mine" })).ok).toMatchObject({ cancelled: true });
    for (const name of ["cancel_event", "change_event"]) expect((await call(name, { event_id: "theirs", title: "x" })).error).toContain("Somebody else made that event");
    expect((await call("cancel_event", { event_id: "mine" })).error).toContain("not in your calendar");
    expect(account.events.map((e) => e.id)).toEqual(["theirs"]);
    expect(world.writes).toHaveLength(1);
  });

  it("sends a meeting a guest booked to cancel_booking", async () => {
    account.events = [{ id: "e1", start: at(3), organizer: { email: "ann@a.test", self: true } }];
    await sql`insert into bookings (id, user_id, org_id, title, starts_at, ends_at, guest_name, guest_email, guest_note, status, event_id, cancel_token_hash)
      values ('bk_1', 'u_ann', 'org_a', 'Intro', ${at(3)}, ${at(4)}, 'Dana', 'dana@example.com', '', 'confirmed', 'e1', 'h')`;
    expect((await call("cancel_event", { event_id: "e1" })).error).toContain("bk_1");
    expect(world.writes).toEqual([]);
  });

  it("does not say nothing happened when the calendar did not answer", async () => {
    account.refuse = { status: 503, body: {} };
    expect((await call("add_event", { title: "x", start: at(3) })).error).toContain("may or may not have happened");
    account.refuse = { status: 400, body: {} };
    expect((await call("add_event", { title: "x", start: at(3) })).error).toContain("nothing was changed");
  });

  it("asks for the permission it lacks, and writes nothing", async () => {
    await connect(provider, "read");
    expect((await call("add_event", { title: "x", start: at(3) })).error).toContain("purpose 'booking'");
    expect(world.calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });
});

it("refuses what is not a time, a length or an address", async () => {
  await connect("google");
  const base = { title: "x", start: at(3) };
  for (const bad of [{ start: "tomorrow" }, { start: "2027-01-12T09:00:00" }, { start: at(-5) }, { minutes: 0 }, { minutes: "30" }, { guests: ["dana"] }, { guests: "dana@example.com" }, { title: " " }]) {
    expect((await call("add_event", { ...base, ...bad })).error, JSON.stringify(bad)).toBeTruthy();
  }
  expect((await call("change_event", { event_id: "e1" })).error).toContain("Say what to change");
  expect(world.writes).toEqual([]);
});
