import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCalendars, type FakeEvent } from "../tests/fake-calendars";

vi.mock("server-only", () => ({}));
vi.stubEnv("AUTH_SECRET", "test-secret-for-calendar-tokens-0123456789");
for (const key of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"]) vi.stubEnv(key, "test");

/**
 * A change is there on the next sync, whatever else is on the calendar and whoever else is on the invite, and
 * a connection that stopped working is said to its person.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const { runCalendarSync, syncOneConnection } = await import("./sync");

const world = fakeCalendars();
vi.stubGlobal("fetch", world.fetch);
afterAll(() => testDb.drop());

const BASE = Math.ceil(Date.now() / 60_000) * 60_000;
const at = (min: number) => new Date(BASE + min * 60_000).toISOString();
const HOUR = 60;
const DAY = 24 * HOUR;
const PROVIDERS = ["google", "microsoft"] as const;

async function connect(who: string, provider: "google" | "microsoft", events: FakeEvent[]) {
  const sql = db.getDb()!;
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
    lastSyncedAt: new Date(Date.now() - 60_000).toISOString(),
  });
  const account = { events } as { events: FakeEvent[]; refuse?: { status: number; body: unknown }; hang?: boolean };
  world.accounts.set(`t_${who}`, account);
  return account;
}
const sync = async (who: string) => syncOneConnection((await db.listSyncConnections()).find((c) => c.userId === `u_${who}`)!);
const rows = async () => [
  ...(await db.getDb()!<{ owner: string; event: string; start: string; status: string }[]>`
    select created_by as owner, split_part(calendar_event_id, ':', 1) as event, started_at as start, status
      from meetings order by started_at, id`),
];
const bell = async () => [...(await db.getDb()!`select user_id, href, count from inbox_notices`)];
const live = async () => (await rows()).filter((r) => r.status !== "cancelled");

beforeEach(async () => {
  const sql = db.getDb()!;
  await sql`delete from meetings`;
  await sql`delete from calendar_connections`;
  await sql`delete from inbox_notices`;
  await sql`delete from users`;
  await sql`delete from organizations`;
  await sql`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A')`;
  world.accounts.clear();
  world.refresh.clear();
  world.calls.length = 0;
  world.pageSize.google = world.pageSize.microsoft = 250;
});

describe.each(PROVIDERS)("%s", (provider) => {
  it("follows a move, a rename, a cancellation and a delete", async () => {
    const account = await connect("ann", provider, [{ id: "e1", start: at(HOUR) }, { id: "e2", start: at(2 * HOUR), link: "https://meet.google.com/bbb-bbbb-bbb" }]);
    await sync("ann");
    account.events = [{ id: "e1", title: "Renamed", start: at(5 * HOUR) }];
    await sync("ann");
    expect(await rows()).toMatchObject([{ event: "e2", status: "cancelled" }, { event: "e1", start: at(5 * HOUR), status: "upcoming" }]);
    account.events = [{ id: "e1", start: at(5 * HOUR), cancelled: true }];
    await sync("ann");
    expect(await live()).toEqual([]);
  });

  it("shows a meeting made again with the same link at the time of one that was deleted", async () => {
    const account = await connect("ann", provider, [{ id: "e1", start: at(HOUR) }]);
    await sync("ann");
    account.events = [{ id: "e2", start: at(HOUR) }];
    await sync("ann");
    expect(await live()).toMatchObject([{ event: "e2", start: at(HOUR), status: "upcoming" }]);
  });

  it("follows a meeting moved to where a cancelled one with the same link was", async () => {
    const account = await connect("ann", provider, [{ id: "e1", start: at(HOUR) }, { id: "e2", start: at(3 * HOUR) }]);
    await sync("ann");
    account.events = [{ id: "e2", start: at(HOUR) }];
    await sync("ann");
    expect(await live()).toMatchObject([{ event: "e2", start: at(HOUR), status: "upcoming" }]);
  });

  it("follows two meetings of one series that swap times", async () => {
    const account = await connect("ann", provider, [{ id: "e1", start: at(HOUR) }, { id: "e2", start: at(3 * HOUR) }]);
    await sync("ann");
    account.events = [{ id: "e1", start: at(3 * HOUR) }, { id: "e2", start: at(HOUR) }];
    await sync("ann");
    expect(await live()).toMatchObject([{ event: "e2", start: at(HOUR) }, { event: "e1", start: at(3 * HOUR) }]);
  });

  it("leaves no second copy when a meeting goes back to a time that has its record", async () => {
    const [then, later] = [at(-20), at(5 * HOUR)];
    const account = await connect("ann", provider, [{ id: "e1", start: then }]);
    await sync("ann");
    await db.getDb()!`update meetings set status = 'done', data = data || '{"status":"done"}'::jsonb`;
    account.events = [{ id: "e1", start: later }];
    await sync("ann");
    expect(await live()).toHaveLength(2);
    account.events = [{ id: "e1", start: then }];
    await sync("ann");
    expect(await live()).toMatchObject([{ start: then, status: "done" }]);
  });

  it("moves the row a call has, although a teammate's calendar shows the move first", async () => {
    const accounts = [await connect("ann", provider, []), await connect("bob", provider, [])];
    // Outlook names one event differently in each mailbox.
    const show = (start: string) =>
      accounts.forEach((a, i) => (a.events = [{ id: provider === "google" ? "e1" : `e1-${i}`, start }, { id: `next-${i}`, start: at(2 * DAY) }]));
    show(at(HOUR));
    await sync("ann");
    await sync("bob");
    show(at(5 * HOUR));
    await sync("bob");
    await sync("ann");
    await sync("bob");
    expect(await rows()).toMatchObject([{ owner: "u_ann", start: at(5 * HOUR), status: "upcoming" }, { owner: "u_ann", start: at(2 * DAY) }]);
  });

  it("keeps a teammate's meeting when somebody else on the invite is taken off it", async () => {
    const event: FakeEvent = { id: "e1", start: at(HOUR) };
    const ann = await connect("ann", provider, [event]);
    await connect("bob", provider, [event]);
    await sync("ann");
    await sync("bob");
    ann.events = [];
    await sync("ann");
    await sync("bob");
    expect(await live()).toMatchObject([{ owner: "u_bob", status: "upcoming" }]);
  });

  it("keeps a meeting moved weeks ahead at its new date, and brings it back", async () => {
    const account = await connect("ann", provider, [{ id: "e1", start: at(HOUR) }]);
    await sync("ann");
    for (const start of [at(10 * DAY), at(200 * DAY), at(2 * HOUR)]) {
      account.events = [{ id: "e1", start }];
      await sync("ann");
      expect(await rows()).toMatchObject([{ event: "e1", start, status: "upcoming" }]);
    }
    account.events = [];
    await sync("ann");
    expect(await live()).toEqual([]);
  });

  it("drops a deleted meeting although the past holds more than one read carries", async () => {
    world.pageSize.google = world.pageSize.microsoft = 2;
    const past = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, start: at(-(i + 1) * DAY) }));
    const account = await connect("ann", provider, [...past, { id: "e1", start: at(HOUR) }]);
    await sync("ann");
    account.events = past;
    await sync("ann");
    expect((await live()).filter((r) => r.event === "e1")).toEqual([]);
  });

  it("asks for a new token when the provider refuses the one it holds, and says so when that is refused too", async () => {
    await connect("ann", provider, []);
    world.accounts.delete("t_ann");
    world.accounts.set("t_new", { events: [{ id: "e1", start: at(HOUR) }] });
    world.refresh.set("r_ann", { accessToken: "t_new" });
    expect((await runCalendarSync()).errors).toEqual([]);
    expect(await live()).toHaveLength(1);

    world.accounts.clear();
    world.refresh.clear();
    await runCalendarSync();
    await runCalendarSync();
    expect((await db.getCalendarConnection("u_ann"))?.needsReconnectAt).toBeTruthy();
    expect(await bell()).toEqual([{ user_id: "u_ann", href: "/settings/calendar", count: 1 }]);
  });

  it("leaves everything as it is while the calendar does not answer", async () => {
    const account = await connect("ann", provider, [{ id: "e1", start: at(HOUR) }]);
    await sync("ann");
    account.refuse = { status: 400, body: { error: { code: "bad" } } };
    expect((await runCalendarSync()).errors).toHaveLength(1);
    expect(await live()).toHaveLength(1);
    expect((await db.getCalendarConnection("u_ann"))?.needsReconnectAt).toBeNull();
    expect(await bell()).toEqual([]);
  });
});

it("reads the other calendars while one does not answer", async () => {
  const deadline = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("too slow", "TimeoutError")), 1_000);
    return c.signal;
  });
  try {
    (await connect("ann", "google", [])).hang = true;
    await connect("bob", "google", [{ id: "e1", start: at(HOUR) }]);
    const run = runCalendarSync();
    await vi.waitFor(async () => expect(await live()).toMatchObject([{ owner: "u_bob" }]), { timeout: 900 });
    expect((await run).errors).toEqual([expect.stringContaining("conn u_ann")]);
  } finally {
    deadline.mockRestore();
  }
});

it("tells a person who left the calendar box unticked at Google, and not one whose server has the API off", async () => {
  const refuse = (reason: string) => ({ status: 403, body: { error: { code: 403, errors: [{ reason }] } } });
  (await connect("ann", "google", [])).refuse = refuse("insufficientPermissions");
  (await connect("bob", "google", [])).refuse = refuse("accessNotConfigured");
  await runCalendarSync();
  expect(await bell()).toMatchObject([{ user_id: "u_ann" }]);
});
