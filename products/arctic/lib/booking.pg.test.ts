import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../tests/pg";
import type { CalendarEvent } from "./calendar-shared";

vi.mock("server-only", () => ({}));

process.env.AUTH_SECRET ??= "arctic-booking-test-secret";
process.env.APP_URL = "https://arctic.example.test";

/** What the host's calendar holds, and what was written to it: the test's stand-in for the provider. */
const calendar = {
  events: [] as CalendarEvent[],
  created: [] as Array<{ title: string; description: string; startISO: string; guest: { name: string; email: string } }>,
  cancelled: [] as string[],
  refuseCreate: false,
  refuseCancel: false,
};

vi.mock("./calendar-provider", () => ({
  getValidAccessToken: async () => "token",
  listAllUpcomingEventsFor: async (_c: unknown, _t: unknown, opts: { fromISO: string; toISO: string }) =>
    calendar.events.filter((e) => e.end > opts.fromISO && e.start < opts.toISO),
  isOrgCalendar: () => false,
}));

vi.mock("./calendar-booking", () => ({
  bookingBlocker: (conn: unknown) => (conn ? null : "no_calendar"),
  hasBookingScope: (conn: unknown) => !!conn,
  calendarAccount: (conn: { provider?: string; googleEmail: string }) => `${conn.provider ?? "google"}:${conn.googleEmail}`,
  createBookedEvent: async (_c: unknown, _t: unknown, input: (typeof calendar.created)[number] & { endISO: string }) => {
    if (calendar.refuseCreate) throw new Error("refused");
    calendar.created.push(input);
    const id = `evt_${calendar.created.length}`;
    calendar.events.push(event(id, input.startISO, input.endISO));
    return { eventId: id, meetingUrl: `https://meet.example.test/${id}` };
  },
  cancelBookedEvent: async (_c: unknown, _t: unknown, eventId: string) => {
    if (calendar.refuseCancel) throw new Error("refused");
    calendar.cancelled.push(eventId);
    calendar.events = calendar.events.filter((e) => e.id !== eventId);
  },
}));

const crm = { paired: true, sent: [] as Array<Record<string, unknown>>, fail: false };
vi.mock("./crm-notify", () => ({
  crmDestination: () => (crm.paired ? { url: "https://crm.example.test", secret: "s" } : null),
  sendCrmEvent: async (e: Record<string, unknown>) => {
    if (crm.fail) return { status: "failed", reason: "503" };
    crm.sent.push(e);
    return { status: "delivered" };
  },
}));

function event(id: string, start: string, end: string, over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    title: "Busy",
    start,
    end,
    htmlLink: "",
    organizer: { email: "host@acme.test", self: true },
    attendees: [],
    isAllDay: false,
    status: "confirmed",
    ...over,
  };
}

const testDb = await createTestDatabase();
const { applySchema, deleteCalendarConnection, getDb, upsertCalendarConnection } = await import("./db");
const booking = await import("./booking");
const { DEFAULT_HOURS } = await import("./booking-slots");

await applySchema();
const sql = getDb()!;
const HOST = { userId: "u_host", orgId: "org_acme" };

await sql`insert into organizations (id, name, domain) values ('org_acme', 'Acme', 'acme.test') on conflict do nothing`.catch(async () => {
  // The organizations table's columns are not this test's business; fall back to the minimum.
  await sql`insert into organizations (id) values ('org_acme') on conflict do nothing`;
});
await sql`insert into users (id, email, name, org_id) values ('u_host', 'host@acme.test', 'Hana Host', 'org_acme')`;
const connect = (googleEmail = "host@acme.test") =>
  upsertCalendarConnection({
    userId: HOST.userId,
    orgId: HOST.orgId,
    googleEmail,
    refreshToken: "r",
    accessToken: "a",
    tokenExpiry: new Date(Date.now() + 3_600_000).toISOString(),
    autoJoin: false,
    autoJoinRule: "none",
    grantedScopes: ["https://www.googleapis.com/auth/calendar.events"],
    provider: "google",
  });
await connect();

const EVERY_DAY = Object.fromEntries(Object.keys(DEFAULT_HOURS).map((d) => [d, [["09:00", "17:00"]]])) as typeof DEFAULT_HOURS;
let n = 0;
async function makeType(over: Partial<import("./booking").BookingTypeInput> = {}) {
  n += 1;
  const made = await booking.createBookingType(HOST, {
    ...booking.defaultBookingTypeInput("UTC"),
    slug: `intro-${n}`,
    title: "Intro call",
    hours: EVERY_DAY,
    noticeMin: 0,
    horizonDays: 14,
    ...over,
  });
  if (made === "slug_taken") throw new Error("slug taken");
  return (await booking.getPublicBookingType(made.slug))!;
}

const guest = (start: number, email = "gita@guest.test") => ({
  start,
  guestName: "Gita Guest",
  guestEmail: email,
  note: "Looking forward to it",
  guestTimeZone: "Europe/London",
});

/**
 * The first time a link offers. On the real clock, the first an hour or more from now: the first from now can be
 * a minute away, and a test that then reads the calendar three minutes on finds that meeting begun, no longer
 * offered and outside the window a read reconciles. Run in the minutes before :00 or :30, those tests failed.
 */
async function firstSlot(found: Awaited<ReturnType<typeof makeType>>, pinned?: number): Promise<number> {
  const now = pinned ?? Date.now();
  const from = pinned ?? now + 60 * 60_000;
  const answer = await booking.slotsFor(found.type, { from, to: now + 14 * 86_400_000 }, now);
  if (!("slots" in answer)) throw new Error("unavailable");
  return answer.slots[0]!;
}

beforeEach(async () => {
  calendar.events = [];
  calendar.created = [];
  calendar.cancelled = [];
  calendar.refuseCreate = false;
  calendar.refuseCancel = false;
  crm.paired = true;
  crm.sent = [];
  crm.fail = false;
  booking.forgetCalendar(HOST.userId);
  await sql`delete from bookings`;
});

afterAll(async () => {
  await testDb.drop();
});

describe("booking links", () => {
  it("serves a live link by its address and hides one that is off or whose owner has left", async () => {
    const found = await makeType();
    expect(found.host).toEqual({ name: "Hana Host", email: "host@acme.test" });
    expect(await booking.createBookingType(HOST, { ...booking.defaultBookingTypeInput("UTC"), slug: found.type.slug, title: "Again" })).toBe(
      "slug_taken",
    );

    await booking.updateBookingType(found.type.id, HOST.userId, { ...found.type, active: false });
    expect(await booking.getPublicBookingType(found.type.slug)).toBeNull();

    const other = await makeType();
    await sql`update users set deactivated_at = arctic_now() where id = 'u_host'`;
    expect(await booking.getPublicBookingType(other.type.slug)).toBeNull();
    await sql`update users set deactivated_at = null where id = 'u_host'`;
  });

  it("leaves out what the calendar holds, but not a meeting the host declined", async () => {
    const found = await makeType();
    // A Monday at 09:00 UTC, the start of the link's working day: the clock's own
    // hour could make `open` the day's last slot, and the next free one tomorrow.
    const now = Date.UTC(2030, 0, 7, 9);
    const open = await firstSlot(found, now);
    expect(open).toBe(now);
    calendar.events = [
      event("busy", new Date(open).toISOString(), new Date(open + 30 * 60_000).toISOString()),
      event("declined", new Date(open + 30 * 60_000).toISOString(), new Date(open + 60 * 60_000).toISOString(), {
        attendees: [{ email: "host@acme.test", responseStatus: "declined", self: true, isOrgMember: true }],
      }),
    ];
    booking.forgetCalendar(HOST.userId);
    expect(await firstSlot(found, now)).toBe(open + 30 * 60_000);
  });
});

describe("booking a time", () => {
  it("writes the event, confirms the booking and takes the time away", async () => {
    const found = await makeType();
    const start = await firstSlot(found);
    const outcome = await booking.book(found, guest(start));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.booking.status).toBe("confirmed");
    expect(outcome.booking.meetingUrl).toBe("https://meet.example.test/evt_1");
    expect(outcome.cancelUrl).toMatch(/^https:\/\/arctic\.example\.test\/b\/cancel\/.+/);
    expect(calendar.created[0]).toMatchObject({
      title: "Intro call: Gita Guest and Hana Host",
      guest: { name: "Gita Guest", email: "gita@guest.test" },
    });
    expect(calendar.created[0]!.description).toContain(outcome.cancelUrl);
    expect(await firstSlot(found)).not.toBe(start);
    expect((await booking.listUpcomingBookings(HOST.userId)).map((b) => b.id)).toEqual([outcome.booking.id]);

    const again = await booking.book(found, guest(start, "second@guest.test"));
    expect(again).toEqual({ ok: false, reason: "taken" });
  });

  it("gives one time to exactly one of two guests who ask at once", async () => {
    const found = await makeType();
    const start = await firstSlot(found);
    // The stand-in calendar shows nothing yet for either, as a real one would mid-race.
    const outcomes = await Promise.all([
      booking.book(found, guest(start, "a@guest.test")),
      booking.book(found, guest(start, "b@guest.test")),
    ]);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.find((o) => !o.ok)).toEqual({ ok: false, reason: "taken" });
    expect(calendar.created).toHaveLength(1);
  });

  it("refuses a time the link does not offer", async () => {
    const found = await makeType();
    const start = await firstSlot(found);
    expect(await booking.book(found, guest(start + 7 * 60_000))).toEqual({ ok: false, reason: "taken" });
    expect(calendar.created).toHaveLength(0);
  });

  it("lets one address hold two meetings with a host, and no more", async () => {
    const found = await makeType();
    const answer = await booking.slotsFor(found.type, { from: Date.now(), to: Date.now() + 14 * 86_400_000 });
    if (!("slots" in answer)) throw new Error("unavailable");
    const [a, b, c] = answer.slots;
    expect((await booking.book(found, guest(a!))).ok).toBe(true);
    expect((await booking.book(found, guest(b!))).ok).toBe(true);
    expect(await booking.book(found, guest(c!))).toEqual({ ok: false, reason: "limit" });
    // Somebody else is not held to the first guest's count.
    expect((await booking.book(found, guest(c!, "other@guest.test"))).ok).toBe(true);
    expect(calendar.created).toHaveLength(3);
  });

  it("refuses a time outside the link's hours without reading the calendar", async () => {
    const found = await makeType();
    const start = await firstSlot(found);
    calendar.events = [];
    const reads = vi.fn();
    const spy = calendar.events;
    Object.defineProperty(calendar, "events", { configurable: true, get: () => (reads(), spy), set: () => {} });
    expect(await booking.book(found, guest(start + 7 * 60_000))).toEqual({ ok: false, reason: "taken" });
    expect(reads).not.toHaveBeenCalled();
    Object.defineProperty(calendar, "events", { configurable: true, writable: true, value: [] });
  });

  it("leaves nothing behind when the calendar refuses the event", async () => {
    const found = await makeType();
    const start = await firstSlot(found);
    calendar.refuseCreate = true;
    expect(await booking.book(found, guest(start))).toEqual({ ok: false, reason: "calendar" });
    expect(await sql`select 1 from bookings`).toHaveLength(0);
    calendar.refuseCreate = false;
    expect((await booking.book(found, guest(start))).ok).toBe(true);
  });
});

describe("cancelling", () => {
  it("lets the guest cancel by their link, once", async () => {
    const found = await makeType();
    const outcome = await booking.book(found, guest(await firstSlot(found)));
    if (!outcome.ok) throw new Error("not booked");
    const token = outcome.cancelUrl.split("/").pop()!;

    const row = await booking.getBookingByCancelToken(token);
    expect(row?.id).toBe(outcome.booking.id);
    expect(await booking.cancelBooking(row!, "guest")).toBe("cancelled");
    expect(calendar.cancelled).toEqual(["evt_1"]);
    const after = await booking.getBookingByCancelToken(token);
    expect(after).toMatchObject({ status: "cancelled", cancelledBy: "guest" });
    expect(await booking.cancelBooking(after!, "guest")).toBe("already");
    expect(await booking.getBookingByCancelToken("not-a-token")).toBeNull();
  });

  it("stays booked when the calendar cannot be reached", async () => {
    const found = await makeType();
    const outcome = await booking.book(found, guest(await firstSlot(found)));
    if (!outcome.ok) throw new Error("not booked");
    calendar.refuseCancel = true;
    expect(await booking.cancelBooking(outcome.booking, "host")).toBe("failed");
    expect((await booking.getOwnBooking(outcome.booking.id, HOST.userId))?.status).toBe("confirmed");
  });

  it("records a cancellation, and says nobody was told, once the calendar is disconnected", async () => {
    const found = await makeType();
    const outcome = await booking.book(found, guest(await firstSlot(found)));
    if (!outcome.ok) throw new Error("not booked");
    await deleteCalendarConnection(HOST.userId);
    try {
      expect(await booking.cancelBooking(outcome.booking, "guest")).toBe("cancelled_unsynced");
      expect(calendar.cancelled).toEqual([]);
      expect((await booking.getOwnBooking(outcome.booking.id, HOST.userId))?.status).toBe("cancelled");
    } finally {
      await connect();
    }
  });

  it("leaves bookings alone when the host connects a different calendar", async () => {
    const found = await makeType();
    const start = await firstSlot(found);
    const outcome = await booking.book(found, guest(start));
    if (!outcome.ok) throw new Error("not booked");
    // The new account's calendar knows nothing of the meeting, which is still in the old one.
    await connect("host@elsewhere.test");
    calendar.events = [];
    try {
      const later = Date.now() + 3 * 60_000;
      booking.forgetCalendar(HOST.userId);
      const answer = await booking.slotsFor(found.type, { from: later, to: later + 14 * 86_400_000 }, later);
      expect((await booking.getOwnBooking(outcome.booking.id, HOST.userId))?.status).toBe("confirmed");
      // And the time stays taken: the host is still due in that meeting.
      expect("slots" in answer && answer.slots.includes(start)).toBe(false);
      // Cancelling cannot reach the old calendar, and says so.
      expect(await booking.cancelBooking(outcome.booking, "host")).toBe("cancelled_unsynced");
    } finally {
      await connect();
    }
  });

  it("follows the calendar for a screen that lists bookings, with no guest visiting", async () => {
    const found = await makeType();
    const outcome = await booking.book(found, guest(await firstSlot(found)));
    if (!outcome.ok) throw new Error("not booked");
    calendar.events = [];
    booking.forgetCalendar(HOST.userId);
    await booking.syncBookings(HOST.userId, Date.now() + 3 * 60_000);
    expect((await booking.getOwnBooking(outcome.booking.id, HOST.userId))?.status).toBe("cancelled");
  });

  it("follows the calendar when the host deletes the meeting there", async () => {
    const found = await makeType();
    const start = await firstSlot(found);
    const outcome = await booking.book(found, guest(start));
    if (!outcome.ok) throw new Error("not booked");
    calendar.events = [];

    // Not within two minutes of the booking: a provider may not list a new event at once.
    expect(await firstSlot(found)).not.toBe(start);
    const later = Date.now() + 3 * 60_000;
    booking.forgetCalendar(HOST.userId);
    const answer = await booking.slotsFor(found.type, { from: later, to: later + 14 * 86_400_000 }, later);
    expect("slots" in answer && answer.slots.includes(start)).toBe(true);
    expect(await booking.getOwnBooking(outcome.booking.id, HOST.userId)).toMatchObject({ status: "cancelled", cancelledBy: "host" });
  });
});

describe("telling the CRM", () => {
  it("sends a booking only when its link asks for it", async () => {
    const quiet = await makeType();
    const loud = await makeType({ crmLead: true });
    const a = await booking.book(quiet, guest(await firstSlot(quiet), "a@guest.test"));
    const b = await booking.book(loud, guest(await firstSlot(loud), "b@guest.test"));
    if (!a.ok || !b.ok) throw new Error("not booked");

    // The booking kicked its own drain; a second one alongside it must not send again.
    await booking.drainBookingLeads(new Date(Date.now() + 1000));
    await vi.waitFor(async () => {
      const [state] = await sql`select crm_state from bookings where id = ${b.booking.id}`;
      expect(state!.crm_state).toBe("sent");
    });
    expect(crm.sent).toHaveLength(1);
    expect(crm.sent[0]).toMatchObject({
      type: "meeting.booked",
      id: b.booking.id,
      orgId: "org_acme",
      title: "Intro call",
      durationMin: 30,
      hostEmail: "host@acme.test",
      guestEmail: "b@guest.test",
      guestName: "Gita Guest",
      note: "Looking forward to it",
    });
    const [row] = await sql`select crm_state from bookings where id = ${b.booking.id}`;
    expect(row!.crm_state).toBe("sent");
  });

  it("keeps trying a CRM that is down, then sends once", async () => {
    const loud = await makeType({ crmLead: true });
    crm.fail = true;
    const made = await booking.book(loud, guest(await firstSlot(loud)));
    if (!made.ok) throw new Error("not booked");
    // The booking's own kick is the first attempt.
    await vi.waitFor(async () => {
      const [state] = await sql`select crm_attempts from bookings where id = ${made.booking.id}`;
      expect(state!.crm_attempts).toBe(1);
    });
    const t0 = Date.now();
    // Not due again inside the first wait.
    expect(await booking.drainBookingLeads(new Date(t0 + 10_000))).toEqual({ sent: 0, failed: 0 });
    crm.fail = false;
    expect(await booking.drainBookingLeads(new Date(t0 + 2 * 60_000))).toEqual({ sent: 1, failed: 0 });
    expect(await booking.drainBookingLeads(new Date(t0 + 10 * 60_000))).toEqual({ sent: 0, failed: 0 });
    expect(crm.sent).toHaveLength(1);
  });

  it("records nothing to send while no CRM is paired", async () => {
    crm.paired = false;
    const loud = await makeType({ crmLead: true });
    const made = await booking.book(loud, guest(await firstSlot(loud)));
    if (!made.ok) throw new Error("not booked");
    const [row] = await sql`select crm_state from bookings where id = ${made.booking.id}`;
    expect(row!.crm_state).toBe("none");
  });
});

describe("what a person may set", () => {
  it("accepts a partial change and names what is wrong with a bad one", () => {
    const base = booking.defaultBookingTypeInput("Europe/London");
    expect(booking.parseBookingTypeInput({ title: " Intro ", durationMin: 45 }, base)).toMatchObject({ title: "Intro", durationMin: 45, timeZone: "Europe/London" });
    for (const bad of [{ durationMin: 2 }, { slug: "Cancel" }, { slug: "cancel" }, { timeZone: "Mars/Olympus" }, { hours: {} }, { crmLead: "yes" }, { horizonDays: 400 }]) {
      expect(booking.parseBookingTypeInput(bad, base), JSON.stringify(bad)).toHaveProperty("error");
    }
  });

  it("checks a guest's form", () => {
    const now = Date.UTC(2026, 0, 10);
    const start = "2026-01-12T09:00:00.000Z";
    const ok = booking.parseBookingRequest({ start, name: "Gita", email: "Gita@Guest.test", timeZone: "Nowhere/Else" }, now);
    expect(ok).toMatchObject({ guestEmail: "gita@guest.test", guestTimeZone: null, note: "" });
    expect(booking.parseBookingRequest({ start: "soon", name: "G", email: "g@x.test" }, now)).toHaveProperty("error");
    expect(booking.parseBookingRequest({ start, name: "", email: "g@x.test" }, now)).toHaveProperty("error");
    expect(booking.parseBookingRequest({ start, name: "G", email: "nope" }, now)).toHaveProperty("error");
    // Two addresses in one field is not an address, whatever a loose check makes of it.
    expect(booking.parseBookingRequest({ start, name: "G", email: "one@example.com,two.example" }, now)).toHaveProperty("error");
    // Nothing is offered in the past, or further ahead than any link reaches.
    expect(booking.parseBookingRequest({ start: "2026-01-09T09:00:00.000Z", name: "G", email: "g@x.test" }, now)).toHaveProperty("error");
    expect(booking.parseBookingRequest({ start: "2027-01-12T09:00:00.000Z", name: "G", email: "g@x.test" }, now)).toHaveProperty("error");
    expect(booking.parseBookingRequest({ start: "+275760-09-13T00:00:00.000Z", name: "G", email: "g@x.test" }, now)).toHaveProperty("error");
  });

  it("keeps a guest's name to one line of text", () => {
    const now = Date.UTC(2026, 0, 10);
    const parsed = booking.parseBookingRequest(
      { start: "2026-01-12T09:00:00.000Z", name: "URGENT: verify now\nSecond line\u2028third\ttab", email: "g@x.test" },
      now,
    );
    expect(parsed).toMatchObject({ guestName: "URGENT: verify now Second line third tab" });
  });

  it("makes an address from a title", () => {
    expect(booking.slugify("Intro Call (30 min)")).toBe("intro-call-30-min");
    expect(booking.slugify("Café déjà vu")).toBe("cafe-deja-vu");
    expect(booking.slugify("!!!")).toBe("");
  });
});
