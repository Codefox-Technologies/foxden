import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarWith, CalendarWithEvent, CalendarWithRequest } from "@codefox/shared/contracts/arctic-fennec.ts";
import { openCalendarKey } from "@codefox/shared/contracts/arctic-fennec.ts";
import { calendarCopy, calendarWith } from "@codefox/shared/suite/app-messages.ts";
import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";

/**
 * Meetings on the timeline from the calendars Arctic reads (`ARCTIC_CALENDARS`), beside Fennec's own reading, against a
 * real Postgres, a Google and a Graph that answer from memory, and Arctic's real door. What must hold: switched off or
 * unanswered, everything is as before; switched on, the same meetings are on the same timelines once, neither provider's
 * calendar is read, and one that is gone leaves only when Arctic says so.
 */
const SECRET = "arctic-fennec-integration-secret-0123456789abcdef";
Object.assign(process.env, {
  APP_ORIGIN: "https://crm.test.invalid",
  RECALL_ORIGIN: "https://arctic.test.invalid",
  ARCTIC_WEBHOOK_SECRET: SECRET,
  GOOGLE_PROVIDER: "google",
  GOOGLE_CLIENT_ID: "test",
  GOOGLE_CLIENT_SECRET: "test",
  MICROSOFT_PROVIDER: "microsoft",
  ENTRA_CLIENT_ID: "test",
  ENTRA_CLIENT_SECRET: "test",
  ENTRA_ALLOWED_TENANTS: "11111111-1111-4111-8111-111111111111",
});
const mode = vi.hoisted(() => ({ is: "off" }));
vi.mock("@/config/env", async (original) => {
  const real = await original<typeof import("@/config/env")>();
  return { ...real, env: () => ({ ...real.env(), ARCTIC_CALENDARS: mode.is }) };
});

const { db, sql } = await import("@/db/client");
const schema = await import("@/db/schema");
const { encryptSecret } = await import("@/common/crypto");
const { newId } = await import("@/common/ids");
const { runAutoSync } = await import("@/modules/integrations/google/auto-sync");
const { runMicrosoftAutoSync } = await import("@/modules/integrations/microsoft/sync");
const { calendarChanged } = await import("@codefox/shared/suite/fennec-messages.ts");
const { askerOf } = await import("@codefox/shared/testing/suite-door.ts");
const { POST } = await import("@/app/api/suite/call/route");
const { dispatchJob } = await import("@/worker/handlers");
const { eq } = await import("drizzle-orm");
const tell = askerOf(POST, "fennec", { recall: SECRET });

const stamp = Date.now().toString(36);
const buyerEmail = `buyer-${stamp}@client.test`;
const HOUR = 3_600_000;
const BASE = Math.ceil(Date.now() / HOUR) * HOUR;
const at = (hours: number) => new Date(BASE + hours * HOUR).toISOString();

interface Ev {
  key: string;
  title: string;
  start: string;
  gone?: boolean;
}
/** What each person's calendar holds, by their access token. */
const calendars = new Map<string, Ev[]>();
let calendarReads = 0;
let asked: CalendarWithRequest[] = [];
let arctic: (ask: CalendarWithRequest) => CalendarWith | Response = () => refuse("not_configured", 404);
let copies: { email: string; sealed: string }[] = [];
const door = standInDoor("recall", SECRET, [
  answers(calendarWith, (ask) => (asked.push(ask), arctic(ask))),
  answers(calendarCopy, (ask) => (copies.push(ask), { copied: true })),
]);
const end = (start: string) => new Date(Date.parse(start) + HOUR / 2).toISOString();

vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === "arctic.test.invalid") return door(input, init);
  const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
  const events = calendars.get(token) ?? [];
  if (/\/calendars\/[^/]+\/events$/.test(url.pathname)) {
    calendarReads++;
    return Response.json({
      items: events.map((e) => (e.gone ? { id: e.key, status: "cancelled" } : { id: e.key, status: "confirmed", summary: e.title, start: { dateTime: e.start }, end: { dateTime: end(e.start) }, attendees: [{ email: buyerEmail, responseStatus: "accepted" }] })),
    });
  }
  if (/\/me\/(calendarView|events)$/.test(url.pathname)) {
    calendarReads++;
    const uid = /iCalUId eq '(.+)'/.exec(url.searchParams.get("$filter") ?? "")?.[1];
    const graph = (iso: string) => ({ dateTime: iso.replace("Z", "0000"), timeZone: "UTC" });
    return Response.json({
      value: events
        .filter((e) => !e.gone && (!uid || e.key === `ms:${uid}`))
        .map((e) => ({ id: `id-${e.key}`, iCalUId: e.key.slice(3), subject: e.title, start: graph(e.start), end: graph(end(e.start)), attendees: [{ emailAddress: { address: buyerEmail }, status: { response: "accepted" } }] })),
    });
  }
  // No mail.
  return Response.json({ messages: [], value: [] });
});

const eventOf = (e: Ev, readers: string[]): CalendarWithEvent => ({
  key: e.key, readers, title: e.title, start: e.start, end: end(e.start), allDay: false, location: null, meetingUrl: null, href: null, createdAt: null, organizer: null,
  attendees: [{ email: buyerEmail, name: null, response: "accepted" }],
});

const contactId = newId("cnt");
await db.insert(schema.contacts).values({ id: contactId, firstName: "Bea", lastName: "Buyer", email: buyerEmail, normalizedEmail: buyerEmail });
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const timeline = async () =>
  (await db.select().from(schema.activities).where(eq(schema.activities.contactId, contactId)))
    .filter((a) => a.kind === "meeting")
    .map((a) => ({ title: a.title, at: a.occurredAt.toISOString() }))
    .sort((a, b) => a.at.localeCompare(b.at));

describe.each(["google", "microsoft"] as const)("%s", (provider) => {
  const table = provider === "google" ? schema.googleConnections : schema.microsoftConnections;
  const run = provider === "google" ? () => runAutoSync() : () => runMicrosoftAutoSync();
  const key = (id: string) => (provider === "google" ? id : `ms:${id}`);
  let ann: { id: string; email: string; token: string };
  let bob: typeof ann;

  async function connect(who: string): Promise<typeof ann> {
    const id = newId("usr");
    const email = `${who}-${id.slice(-6).toLowerCase()}@team.test`;
    await db.insert(schema.users).values({ id, email, name: who, role: "member" });
    const token = `t-${id}`;
    const tokenCache = encryptSecret(JSON.stringify({ refreshToken: `key-${id}`, accessToken: token, expiresAt: Date.now() + HOUR }), `${provider}-token`);
    await db.insert(table).values({ userId: id, accountEmail: email, tokenCache });
    calendars.set(token, []);
    return { id, email, token };
  }
  const speaksFor = (people: (typeof ann)[], events: CalendarWithEvent[], gone: string[] = []) => (ask: CalendarWithRequest): CalendarWith => ({
    readers: ask.readers.map((email) => (people.some((p) => p.email === email) ? { email, state: "ready", provider, account: email } : { email, state: "none", provider: null, account: null })),
    events: ask.people.includes(buyerEmail) ? events : [],
    truncated: false,
    gone: ask.known.map((k) => k.key).filter((k) => gone.includes(k)),
  });

  beforeEach(async () => {
    await db.delete(schema.jobOutbox).where(eq(schema.jobOutbox.kind, "calendar.from_arctic"));
    await db.delete(schema.googleSyncedItems);
    await db.delete(schema.activities).where(eq(schema.activities.contactId, contactId));
    await db.delete(schema.googleConnections);
    await db.delete(schema.microsoftConnections);
    calendars.clear();
    asked = [];
    copies = [];
    calendarReads = 0;
    mode.is = "off";
    ann = await connect("ann");
    bob = await connect("bob");
  });

  it("reads the calendars itself while it is off, and asks Arctic nothing", async () => {
    calendars.set(ann.token, [{ key: key("demo"), title: "Demo", start: at(3) }]);
    expect((await run()).errors).toEqual([]);
    expect(await timeline()).toEqual([{ title: "Meeting — Demo", at: at(3) }]);
    calendars.set(ann.token, [{ key: key("demo"), title: "Demo", start: at(3), gone: true }]);
    await run();
    expect(await timeline()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("files the same meetings once when it is switched on, follows a move and a cancellation, and reads no calendar", async () => {
    const demo = { key: key("demo"), title: "Demo", start: at(3) };
    calendars.set(ann.token, [demo]);
    await run();
    calendarReads = 0;
    mode.is = "on";
    arctic = speaksFor([ann, bob], [eventOf(demo, [ann.email, bob.email])]);
    expect((await run()).errors).toEqual([]);
    expect(await timeline()).toEqual([{ title: "Meeting — Demo", at: at(3) }]);

    arctic = speaksFor([ann, bob], [eventOf({ ...demo, start: at(30) }, [ann.email, bob.email])]);
    await run();
    expect(await timeline()).toEqual([{ title: "Meeting — Demo", at: at(30) }]);

    // Not in the answer is not gone: private now, or moved far ahead.
    arctic = speaksFor([ann, bob], []);
    await run();
    expect(await timeline()).toHaveLength(1);
    expect(asked.at(-1)!.known).toEqual([{ key: key("demo"), reader: ann.email }]);
    arctic = speaksFor([ann, bob], [], [key("demo")]);
    await run();
    expect(await timeline()).toEqual([]);
    expect(calendarReads).toBe(0);
  });

  it("asks for one person's meetings at once when Arctic says their calendar changed", async () => {
    const demo = eventOf({ key: key("demo"), title: "Demo", start: at(3) }, [ann.email]);
    arctic = speaksFor([ann, bob], [demo]);
    const queued = () => db.select().from(schema.jobOutbox).where(eq(schema.jobOutbox.kind, "calendar.from_arctic"));
    expect(await tell("recall", calendarChanged, { email: ann.email })).toEqual({ ok: true, data: { taken: false } });
    mode.is = "on";
    expect(await tell("recall", calendarChanged, { email: "nobody@team.test" })).toEqual({ ok: true, data: { taken: false } });
    expect(await queued()).toEqual([]);
    expect(await tell("recall", calendarChanged, { email: ann.email })).toEqual({ ok: true, data: { taken: true } });
    const [job] = await queued();
    await dispatchJob({ ...job!, payload: job!.payload as Record<string, unknown> } as never);
    expect(await timeline()).toEqual([{ title: "Meeting — Demo", at: at(3) }]);
    expect(asked[0]!.readers).toEqual([ann.email]);
    expect(calendarReads).toBe(0);
  });

  it("goes on reading a calendar Arctic does not speak for", async () => {
    mode.is = "on";
    calendars.set(ann.token, [{ key: key("stale"), title: "Never read", start: at(5) }]);
    calendars.set(bob.token, [{ key: key("own"), title: "Bob's", start: at(4) }]);
    const answer = speaksFor([ann, bob], [eventOf({ key: key("demo"), title: "Demo", start: at(3) }, [ann.email])]);
    // Bob's calendar in Arctic is another mailbox than the one he connected here.
    arctic = (ask) => {
      const said = answer(ask);
      return { ...said, readers: said.readers.map((r) => (r.email === bob.email ? { ...r, account: "bob@elsewhere.test" } : r)) };
    };
    await run();
    expect((await timeline()).map((m) => m.title)).toEqual(["Meeting — Demo", "Meeting — Bob's"]);
    // The same address at the other provider is another mailbox too.
    arctic = (ask) => {
      const said = answer(ask);
      return { ...said, readers: said.readers.map((r) => ({ ...r, provider: provider === "google" ? ("microsoft" as const) : ("google" as const) })) };
    };
    calendarReads = 0;
    await run();
    expect(calendarReads).toBeGreaterThanOrEqual(2);
  });

  it("copies a connection to Arctic only where one is wanted, with its key sealed, and only between apps of one client", async () => {
    await db.update(table).set({ scopes: "openid calendar mail" }).where(eq(table.userId, ann.id));
    const wants = (client: string) => (ask: CalendarWithRequest): CalendarWith => ({
      ...speaksFor([bob], [])(ask),
      readers: ask.readers.map((email) => ({ email, state: "none", provider: null, account: null, wanted: email === ann.email })),
      clients: { google: client, microsoft: client },
    });
    for (const [is, client] of [["compare", "test"], ["on", "another"]] as const) {
      mode.is = is;
      arctic = wants(client);
      await run();
      expect(copies).toEqual([]);
    }
    arctic = wants("test");
    await run();
    expect(copies).toMatchObject([{ email: ann.email, provider, account: ann.email, scopes: ["openid", "calendar", "mail"] }]);
    const { sealed } = copies[0]!;
    expect(JSON.stringify(copies)).not.toContain(`key-${ann.id}`);
    expect(openCalendarKey(SECRET, ann.email, sealed)).toBe(`key-${ann.id}`);
    expect(openCalendarKey(SECRET, bob.email, sealed)).toBeNull();
    expect(openCalendarKey("another-secret-0123456789abcdef", ann.email, sealed)).toBeNull();
  });

  it("reads every calendar itself when Arctic is down, too old, or has more than it can say", async () => {
    mode.is = "on";
    calendars.set(ann.token, [{ key: key("demo"), title: "Demo", start: at(3) }]);
    const cut = speaksFor([ann, bob], []);
    for (const answer of [() => refuse("down", 502), () => refuse("unknown_message", 404), (ask: CalendarWithRequest) => ({ ...cut(ask), truncated: true })]) {
      arctic = answer;
      expect((await run()).errors).toEqual([]);
      expect(await timeline()).toEqual([{ title: "Meeting — Demo", at: at(3) }]);
    }
  });

  it("compares in numbers alone, and files its own reading", async () => {
    mode.is = "compare";
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    calendars.set(ann.token, [
      { key: key("both"), title: "Agreed", start: at(3) },
      { key: key("moved"), title: "Moved", start: at(4) },
      { key: key("ours"), title: "Private here", start: at(5) },
    ]);
    arctic = speaksFor([ann], [
      eventOf({ key: key("both"), title: "Agreed", start: at(3) }, [ann.email]),
      eventOf({ key: key("moved"), title: "Moved", start: at(6) }, [ann.email]),
    ]);
    await run();
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes("[arctic-calendars]"));
    log.mockRestore();
    expect(line).toContain("of 2: calendars=1 same=1 moved=1 onlyFennec=1 onlyArctic=0 unread=0");
    expect(line).not.toMatch(/Agreed|Private|@/);
    expect((await timeline()).map((m) => m.at)).toEqual([at(3), at(4), at(5)]);
  });
});
