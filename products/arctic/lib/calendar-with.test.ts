import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { calendarWith } from "@codefox/shared/suite/app-messages.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { calendarChanged } from "@codefox/shared/suite/fennec-messages.ts";
import type { CalendarWithRequest } from "@codefox/shared/contracts/arctic-fennec.ts";
import { askerOf, standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { fakeCalendars, type FakeAccount, type FakeEvent } from "../tests/fake-calendars";

/**
 * What Fennec is told of people's calendars, through the real door, against a fake Google and Microsoft and a real
 * Postgres. What must hold: only events with its contacts, never a private one; one event once, as the mailbox that
 * changed last has it; and nothing is called gone that its own calendar does not say is gone.
 */
vi.mock("server-only", () => ({}));
const SECRET = "arctic-fennec-pair-secret-0123456789abcdef";
for (const [key, value] of Object.entries({
  AUTH_SECRET: "test-secret-for-calendar-tokens-0123456789",
  FENNEC_ORIGIN: "https://fennec.example.test",
  CRM_WEBHOOK_URL: "https://fennec.example.test/api/webhooks/arctic",
  CRM_WEBHOOK_SECRET: SECRET,
}))
  vi.stubEnv(key, value);

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const { syncOneConnection } = await import("./sync");
const { POST } = await import("../app/api/suite/call/route");
const door = askerOf(POST, "recall", { fennec: SECRET });

const world = fakeCalendars();
/** Whom Fennec was told of, and whether it takes their meetings from here. */
const told: string[] = [];
let taken = true;
const fennec = standInDoor("fennec", SECRET, [answers(calendarChanged, ({ email }) => (told.push(email), { taken }))]);
vi.stubGlobal("fetch", ((input, init) => (String(input).startsWith("https://fennec.example.test") ? fennec : world.fetch)(input as string, init)) as typeof fetch);
afterAll(() => testDb.drop());
const sql = db.getDb()!;
const BASE = Math.ceil(Date.now() / 60_000) * 60_000;
const at = (min: number) => new Date(BASE + min * 60_000).toISOString();
const HOUR = 60;
const DAY = 24 * HOUR;
const buyer = [{ email: "Buyer@client.test", response: "accepted" }];

async function connect(who: string, provider: "google" | "microsoft", events: FakeEvent[]): Promise<FakeAccount> {
  await sql`insert into users (id, email, org_id, role) values (${`u_${who}`}, ${`${who}@a.test`}, 'org_a', 'member') on conflict do nothing`;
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
async function ask(readers: string[], more: Partial<CalendarWithRequest> = {}) {
  const said = await door("fennec", calendarWith, {
    readers: readers.map((r) => `${r}@a.test`), from: at(-14 * DAY), to: at(60 * DAY), people: ["buyer@client.test"], known: [], ...more,
  });
  if (!said.ok) throw new Error(JSON.stringify(said));
  return said.data;
}

beforeEach(async () => {
  for (const table of ["meetings", "deleted_calendar_events", "calendar_connections", "users", "organizations"]) await sql.unsafe(`delete from ${table}`);
  await sql`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A')`;
  world.accounts.clear();
});

describe.each(["google", "microsoft"] as const)("%s", (provider) => {
  /** One event as `who`'s mailbox has it: Outlook gives it another id in each, and one UID. */
  const copy = (who: string, id: string, more: Partial<FakeEvent> = {}): FakeEvent =>
    ({ id: provider === "google" ? id : `${id}-${who}`, uid: `uid-${id}`, start: at(HOUR), attendees: buyer, ...more });
  const key = (id: string) => (provider === "google" ? id : `ms:uid-${id}`);

  it("tells of the events with a contact, and of no other", async () => {
    await connect("ann", provider, [
      copy("ann", "demo", { title: "Demo", created: at(-DAY), link: null }),
      copy("ann", "theirs", { title: "Their invite", start: at(DAY), attendees: [], organizer: { email: "buyer@client.test" } }),
      copy("ann", "dentist", { title: "Dentist", attendees: [] }),
      copy("ann", "secret", { title: "Board seat", private: true }),
      copy("ann", "past", { start: at(-20 * DAY) }),
    ]);
    await sync("ann");
    const said = await ask(["ann", "nobody"]);
    expect(said.readers).toEqual([{ email: "ann@a.test", state: "ready", provider, account: "ann@a.test" }, { email: "nobody@a.test", state: "none", provider: null, account: null, wanted: false }]);
    expect(said.events).toMatchObject([
      { key: key("demo"), title: "Demo", start: at(HOUR), allDay: false, createdAt: at(-DAY), readers: ["ann@a.test"], attendees: [{ email: "buyer@client.test", response: "accepted" }] },
      { key: key("theirs"), organizer: { email: "buyer@client.test" } },
    ]);
    expect(JSON.stringify(said)).not.toMatch(/Dentist|Board seat/);
    expect((await ask(["ann"], { people: ["other@client.test"] })).events).toEqual([]);
  });

  it("tells one event once, as the mailbox that changed last has it, whichever was read last", async () => {
    const ann = await connect("ann", provider, [copy("ann", "demo", { changed: at(-DAY) })]);
    const bob = await connect("bob", provider, [copy("bob", "demo", { changed: at(-DAY) })]);
    await sync("ann");
    await sync("bob");
    ann.events = [copy("ann", "demo", { start: at(3 * HOUR), changed: at(-5) })];
    await sync("ann");
    // Bob's mailbox has not heard of the move, and is read after Ann's.
    await sync("bob");
    for (const readers of [["ann", "bob"], ["bob", "ann"]]) {
      const { events } = await ask(readers);
      expect(events).toMatchObject([{ key: key("demo"), start: at(3 * HOUR) }]);
      expect(events[0]!.readers.sort()).toEqual(["ann@a.test", "bob@a.test"]);
    }
    bob.events = [copy("bob", "demo", { start: at(5 * HOUR), changed: at(-1) })];
    await sync("bob");
    expect((await ask(["ann", "bob"])).events).toMatchObject([{ start: at(5 * HOUR) }]);
    // Only the calendars asked about are looked in.
    expect((await ask(["ann"])).events).toMatchObject([{ start: at(3 * HOUR), readers: ["ann@a.test"] }]);
  });

  it("calls an event gone only when its own calendar says so", async () => {
    const ann = await connect("ann", provider, ["deleted", "cancelled", "moved", "shared", "private"].map((id) => copy("ann", id)));
    await connect("bob", provider, [copy("bob", "shared")]);
    await sync("ann");
    await sync("bob");
    ann.events = [copy("ann", "cancelled", { cancelled: true }), copy("ann", "moved", { start: at(200 * DAY) }), copy("ann", "private", { private: true })];
    await sync("ann");
    const known = ["deleted", "cancelled", "moved", "shared", "private"].map((id) => ({ key: key(id), reader: "ann@a.test" }));
    const said = await ask(["ann", "bob"], { known });
    expect(said.gone.sort()).toEqual([key("cancelled"), key("deleted")]);
    expect(said.events.map((e) => e.key)).toEqual([key("shared")]);
    // The calendar does not answer: nothing is known, so nothing is gone.
    ann.refuse = { status: 503, body: {} };
    expect((await ask(["ann", "bob"], { known })).gone).toEqual([]);
  });

  it("speaks for nobody whose calendar stopped, or was not read lately", async () => {
    await connect("ann", provider, [copy("ann", "demo")]);
    await sync("ann");
    const known = [{ key: key("other"), reader: "ann@a.test" }];
    const nothing = { readers: [{ email: "ann@a.test", state: "none", provider: null, account: null, wanted: false }], clients: { google: null, microsoft: null }, events: [], truncated: false, gone: [] };
    await sql`update calendar_connections set last_synced_at = ${at(-3 * HOUR)}`;
    expect(await ask(["ann"], { known })).toEqual(nothing);
    await sql`update calendar_connections set last_synced_at = ${at(0)}, needs_reconnect_at = ${at(0)}`;
    expect(await ask(["ann"], { known })).toEqual(nothing);
  });
});

it("tells Fennec whose calendar changed, only when it did, and not again to a Fennec that does not take it", async () => {
  told.length = 0;
  taken = true;
  const event: FakeEvent = { id: "e1", start: at(HOUR) };
  const ann = await connect("ann", "google", [event]);
  await sync("ann");
  await vi.waitFor(() => expect(told).toEqual(["ann@a.test"]));
  await sync("ann");
  ann.events = [{ ...event, start: at(2 * HOUR) }];
  await sync("ann");
  await vi.waitFor(() => expect(told).toEqual(["ann@a.test", "ann@a.test"]));
  taken = false;
  const dee = await connect("dee", "google", [event]);
  await sync("dee");
  await vi.waitFor(() => expect(told).toHaveLength(3));
  dee.events = [];
  await sync("dee");
  await new Promise((r) => setTimeout(r, 100));
  expect(told).toHaveLength(3);
});

it("answers Fennec alone, and only while the meeting push goes to it", async () => {
  vi.stubEnv("CRM_WEBHOOK_URL", "https://another-crm.example.test/hook");
  expect(await door("fennec", calendarWith, { readers: ["ann@a.test"], from: at(0), to: at(1), people: [], known: [] })).toMatchObject({ ok: false, status: 404, error: "not_configured" });
});
