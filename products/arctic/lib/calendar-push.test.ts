import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCalendars, type FakeEvent } from "../tests/fake-calendars";

vi.mock("server-only", () => ({}));
vi.stubEnv("AUTH_SECRET", "test-secret-for-calendar-tokens-0123456789");
vi.stubEnv("APP_URL", "https://meet.example.com");

/**
 * What must hold: a change is here within seconds of a notice, a minute with nothing new reads no calendar,
 * only a notice with our own seal starts anything, and an install no provider can reach still syncs.
 */

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const { runCalendarSync } = await import("./sync");
const { disconnectCalendar } = await import("./calendar-org");
const { sealChannel } = await import("./calendar-push");
const google = (await import("../app/api/webhooks/calendar/google/route")).POST;
const microsoft = (await import("../app/api/webhooks/calendar/microsoft/route")).POST;

const world = fakeCalendars();
vi.stubGlobal("fetch", world.fetch);
afterAll(() => testDb.drop());

const PROVIDERS = ["google", "microsoft"] as const;
type Provider = (typeof PROVIDERS)[number];
const BASE = Math.ceil(Date.now() / 60_000) * 60_000;
const at = (min: number) => new Date(BASE + min * 60_000).toISOString();
const sql = db.getDb()!;

async function connect(who: string, provider: Provider, events: FakeEvent[]) {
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
  const account: { events: FakeEvent[]; forgetTokens?: boolean } = { events };
  world.accounts.set(`t_${who}`, account);
  return account;
}
const live = async () => [...(await sql<{ start: string }[]>`select started_at as start from meetings where status = 'upcoming' order by 1`)].map((r) => r.start);
const wholeReads = () => {
  const n = world.calls.filter((c) => /GET .*(calendars\/primary\/events|calendarView)$/.test(c)).length;
  world.calls.length = 0;
  return n;
};
function notice(provider: Provider, over: { seal?: string; lifecycleEvent?: string; state?: string } = {}): Promise<Response> {
  const [id, channel] = [...world.channels][0]!;
  if (provider === "google") {
    const headers = { "x-goog-channel-id": id, "x-goog-channel-token": over.seal ?? String(channel.token), "x-goog-resource-state": over.state ?? "exists" };
    return google(new Request(String(channel.address), { method: "POST", headers }));
  }
  const value = [{ subscriptionId: id, clientState: over.seal ?? channel.clientState, lifecycleEvent: over.lifecycleEvent }];
  return microsoft(new Request(String(channel.notificationUrl), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ value }) }));
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  for (const table of ["meetings", "calendar_connections", "users", "organizations"]) await sql.unsafe(`delete from ${table}`);
  await sql`insert into organizations (id, domain, name) values ('org_a', 'a.test', 'A')`;
  world.accounts.clear();
  world.channels.clear();
  world.refusePush(undefined);
  world.calls.length = 0;
});
afterEach(() => vi.stubEnv("APP_URL", "https://meet.example.com"));

describe.each(PROVIDERS)("%s", (provider) => {
  it("reads a calendar when it changed, and not when it did not", async () => {
    const account = await connect("ann", provider, [{ id: "e1", start: at(60) }]);
    await runCalendarSync();
    expect(await live()).toEqual([at(60)]);
    wholeReads();
    await runCalendarSync();
    expect(wholeReads()).toBe(0);
    account.events = [{ id: "e1", start: at(90) }];
    await runCalendarSync();
    expect(await live()).toEqual([at(90)]);
    expect(wholeReads()).toBeGreaterThan(0);

    account.forgetTokens = true;
    account.events = [{ id: "e1", start: at(120) }];
    expect((await runCalendarSync()).errors).toEqual([]);
    expect(await live()).toEqual([at(120)]);

    // Nothing changed, but the week that is read moved on.
    wholeReads();
    await sql`update calendar_watches set read_at = now() - interval '16 minutes'`;
    account.forgetTokens = false;
    await runCalendarSync();
    expect(wholeReads()).toBeGreaterThan(0);
  });

  it("is told of the same change again when the sync of it failed", async () => {
    const account = await connect("ann", provider, [{ id: "e1", start: at(60) }]);
    await runCalendarSync();
    account.events = [{ id: "e1", start: at(90) }];
    const broken = vi.spyOn(db, "listDeletedCalendarEvents").mockRejectedValueOnce(new Error("gone for a moment"));
    expect((await runCalendarSync()).errors).toHaveLength(1);
    expect(await live()).toEqual([at(60)]);
    broken.mockRestore();
    await runCalendarSync();
    expect(await live()).toEqual([at(90)]);
  });

  it("follows a notice within two seconds, once for a burst", async () => {
    const account = await connect("ann", provider, [{ id: "e1", start: at(60) }]);
    await runCalendarSync();
    expect(world.channels.size).toBe(1);
    account.events = [{ id: "e1", start: at(90) }];
    wholeReads();
    for (const answer of await Promise.all(Array.from({ length: 10 }, () => notice(provider)))) expect(answer.ok).toBe(true);
    await vi.waitFor(async () => expect(await live()).toEqual([at(90)]), { timeout: 2_000 });
    // Ahead and behind: one sync.
    expect(wholeReads()).toBe(2);
  });

  it("starts nothing on a notice without our seal, or for nobody's channel", async () => {
    const account = await connect("ann", provider, []);
    await runCalendarSync();
    account.events = [{ id: "e1", start: at(60) }];
    const id = [...world.channels][0]![0];
    for (const seal of ["", id, `${id}.x`, sealChannel("another")]) expect((await notice(provider, { seal })).status).toBe(provider === "google" || !seal || seal !== sealChannel("another") ? 404 : 202);
    world.calls.length = 0;
    await pause(1_200);
    expect(world.calls).toEqual([]);
    expect(await live()).toEqual([]);
  });

  it("renews a channel before it ends, keeps one, and ends it with the connection", async () => {
    await connect("ann", provider, []);
    await runCalendarSync();
    const [first] = world.channels.keys();
    await runCalendarSync();
    expect([...world.channels.keys()]).toEqual([first]);
    await sql`update calendar_watches set channel_until = now() + interval '1 hour'`;
    await runCalendarSync();
    expect(world.channels.size).toBe(1);
    expect((await db.getCalendarWatch("u_ann"))!.channelUntil!.getTime()).toBeGreaterThan(Date.now() + 5 * 86_400_000);
    await disconnectCalendar("u_ann");
    expect(world.channels.size).toBe(0);
  });

  it("goes on without push where it is refused, and asks again only hours later", async () => {
    world.refusePush({ status: 401, body: { error: { errors: [{ reason: "push.webhookUrlUnauthorized" }] } } });
    const account = await connect("ann", provider, []);
    await runCalendarSync();
    account.events = [{ id: "e1", start: at(60) }];
    world.calls.length = 0;
    expect((await runCalendarSync()).errors).toEqual([]);
    expect(await live()).toEqual([at(60)]);
    expect(world.calls.filter((c) => c.startsWith("POST"))).toEqual([]);
    expect((await db.getCalendarConnection("u_ann"))?.needsReconnectAt).toBeNull();
  });

  it("asks for no channel where no provider can reach the server", async () => {
    await connect("ann", provider, []);
    for (const url of ["http://meet.example.com", "https://localhost:3000", "https://10.0.0.4", "https://arctic.internal"]) {
      vi.stubEnv("APP_URL", url);
      await runCalendarSync();
    }
    expect(world.calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });
});

it("answers Graph's address check, and renews when Graph asks", async () => {
  const check = await microsoft(new Request("https://meet.example.com/api/webhooks/calendar/microsoft?validationToken=a%3Cb%3E%20c", { method: "POST" }));
  expect([check.status, check.headers.get("content-type"), await check.text()]).toEqual([200, "text/plain; charset=utf-8", "a<b> c"]);

  await connect("ann", "microsoft", []);
  await runCalendarSync();
  world.calls.length = 0;
  await notice("microsoft", { lifecycleEvent: "reauthorizationRequired" });
  await runCalendarSync();
  expect(world.calls.filter((c) => c.startsWith("PATCH"))).toHaveLength(1);
  world.channels.set("gone", [...world.channels.values()][0]!);
  await notice("microsoft", { lifecycleEvent: "subscriptionRemoved" });
  world.channels.clear();
  await runCalendarSync();
  expect(world.channels.size).toBe(1);
});

it("makes a new subscription although Graph still holds the one from before a reconnect", async () => {
  await connect("ann", "microsoft", []);
  await runCalendarSync();
  const [first] = world.channels.keys();
  await connect("ann", "microsoft", []);
  await runCalendarSync();
  expect(world.channels.size).toBe(1);
  expect([...world.channels.keys()]).not.toEqual([first]);
});

it("gives a teammate the call at the next run when its owner is taken off it", async () => {
  const event = { id: "e1", start: at(60) };
  const ann = await connect("ann", "google", [event]);
  await connect("bob", "google", [event]);
  await runCalendarSync();
  await runCalendarSync();
  ann.events = [];
  await runCalendarSync();
  await runCalendarSync();
  expect([...(await sql`select created_by from meetings where status = 'upcoming'`)]).toEqual([{ created_by: "u_bob" }]);
});
