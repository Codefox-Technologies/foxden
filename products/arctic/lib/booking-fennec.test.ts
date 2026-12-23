import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FennecBooking } from "@codefox/shared/contracts/arctic-fennec.ts";
import { bookingLinks } from "@codefox/shared/suite/app-messages.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { bookingFile, bookingGuest } from "@codefox/shared/suite/fennec-messages.ts";
import { SUITE_DOOR_HEADER } from "@codefox/shared/suite/message.ts";
import { askerOf, standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { createTestDatabase } from "../tests/pg";

vi.mock("server-only", () => ({}));

/** Arctic's half of a meeting offered from Fennec, against a real Postgres: the links it offers, the guest nobody is told of, and what Fennec hears. */

const SECRET = "arctic-fennec-booking-secret-0123456789abcdef";
const testDb = await createTestDatabase();
Object.assign(process.env, {
  AUTH_SECRET: "booking-fennec-test-secret-000000000000",
  APP_URL: "https://arctic.example.test",
  CRM_WEBHOOK_URL: "https://fennec.example.test/api/webhooks/arctic",
  CRM_WEBHOOK_SECRET: SECRET,
  FENNEC_ORIGIN: "https://fennec.example.test",
  GOOGLE_CLIENT_ID: "test",
  GOOGLE_CLIENT_SECRET: "test",
});
const db = await import("./db");
await db.applySchema();
const raw = db.getDb()!;
await raw`insert into organizations (id, domain, name) values ('org_example_test', 'example.test', 'Example')`;
const lib = await import("./booking-fennec");
const { getBookingByCancelToken } = await import("./booking");
const door = await import("../app/api/suite/call/route");
const guestDoor = await import("../app/api/b/[slug]/book/route");

const REF = "fnc.d.dl_1.ct_1.seal";
let heard: FennecBooking[];
let filed = true;
const fennec = vi.fn<typeof fetch>(standInDoor("fennec", SECRET, [
  answers(bookingGuest, () => ({ guest: { name: "Ana Reyes", email: "ana@northwind.example" } })),
  answers(bookingFile, (booking) => (heard.push(booking), { filed })),
]));

beforeEach(async () => {
  heard = [];
  filed = true;
  fennec.mockClear();
  vi.stubGlobal("fetch", fennec);
  await raw`delete from bookings`;
  await raw`delete from booking_types`;
  await raw`delete from users`;
  await raw`insert into users (id, org_id, email, name, role) values ('u_ruth', 'org_example_test', 'ruth@example.test', 'Ruth Calder', 'member')`;
  await raw`insert into booking_types (id, user_id, org_id, slug, title, duration_min, time_zone, hours) values
    ('bt_1', 'u_ruth', 'org_example_test', 'ruth-site-visit', 'Site visit', 30, 'UTC', '{}'::jsonb)`;
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await testDb.drop();
});

const row = (over: Record<string, unknown> = {}) => ({
  id: "bk_1", type_id: "bt_1", user_id: "u_ruth", org_id: "org_example_test", title: "Site visit",
  starts_at: "2027-01-05T10:00:00.000Z", ends_at: "2027-01-05T10:30:00.000Z", guest_name: "Ana Reyes", guest_email: "ana@northwind.example",
  status: "confirmed", cancel_token_hash: "h", ref: REF, fennec_due_at: "2026-01-01T00:00:00.000Z", ...over,
});
const due = async () => (await raw<{ fennec_due_at: string | null }[]>`select fennec_due_at from bookings`)[0]!.fennec_due_at;

it("answers Fennec the member's own live links and that no calendar can take a booking yet", async () => {
  expect(await askerOf(door.POST, "recall", { fennec: SECRET })("fennec", bookingLinks, { email: "Ruth@example.test" })).toEqual({
    ok: true,
    data: { state: "calendar", links: [{ url: "https://arctic.example.test/b/ruth-site-visit", title: "Site visit", durationMin: 30 }] },
  });
});

describe("a guest Fennec knows", () => {
  it("attack: whoever holds a forwarded link reads neither the name nor the address, booking or cancelling", async () => {
    const res = await guestDoor.POST(
      new Request("https://arctic.example.test/api/b/ruth-site-visit/book", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ start: new Date(Date.now() + 86_400_000).toISOString(), ref: REF }),
      }),
      { params: Promise.resolve({ slug: "ruth-site-visit" }) },
    );
    expect(res.status).toBe(503); // No calendar here: past the guest's name, and at the calendar.
    expect(fennec).toHaveBeenCalledTimes(1);
    expect(await res.text()).not.toMatch(/ana|reyes|northwind/i);

    const { createHash } = await import("node:crypto");
    await raw`insert into bookings ${raw(row({ cancel_token_hash: createHash("sha256").update("token").digest("hex") }))}`;
    expect((await getBookingByCancelToken("token"))?.shownGuest).toBeNull();
  });

  it("who has just answered a form types nothing, and is asked only when Fennec cannot say who they are", async () => {
    const formRef = "fnc.r.rsp_1.seal";
    expect(lib.answeredAForm(formRef)).toBe(true);
    expect(lib.answeredAForm(REF)).toBe(false);
    vi.stubGlobal("fetch", standInDoor("fennec", SECRET, [answers(bookingGuest, () => ({ guest: null }))]));
    const res = await guestDoor.POST(
      new Request("https://arctic.example.test/api/b/ruth-site-visit/book", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: new Date(Date.now() + 86_400_000).toISOString(), ref: formRef }) }),
      { params: Promise.resolve({ slug: "ruth-site-visit" }) },
    );
    expect([res.status, ((await res.json()) as { reason: string }).reason]).toEqual([400, "who"]);
  });

  it("another product's reference is never asked about", async () => {
    expect(await lib.fennecGuest("enr_12345678.signature")).toBeNull();
    expect(fennec).not.toHaveBeenCalled();
  });
});

describe("what Fennec hears of a booking", () => {
  it("is the booking as it stands, once, and that this host keeps their meetings to themselves", async () => {
    await raw`insert into bookings ${raw(row())}`;
    await lib.drainFennecBookings();
    await lib.drainFennecBookings();
    expect(heard).toMatchObject([{ id: "bk_1", status: "booked", ref: REF, shared: false, host: { email: "ruth@example.test" } }]);
    expect(await due()).toBeNull();
  });

  it("is told again, and asks for no second lead, while the form's own is on its way", async () => {
    await raw`update booking_types set crm_lead = true`;
    await raw`insert into bookings ${raw(row({ ref: "fnc.r.rsp_1.seal" }))}`;
    filed = false;
    await lib.drainFennecBookings();
    expect(await due()).not.toBeNull();
    expect((await raw<{ crm_state: string }[]>`select crm_state from bookings`)[0]!.crm_state).toBe("none");
    filed = true;
    await raw`update bookings set fennec_due_at = '2026-01-01T00:00:00.000Z'`;
    await lib.drainFennecBookings();
    expect(await due()).toBeNull();
  });

  it("makes the lead the link asks for only when Fennec does not know the reference", async () => {
    await raw`update booking_types set crm_lead = true`;
    const state = async () => (await raw<{ crm_state: string }[]>`select crm_state from bookings`)[0]!.crm_state;
    await raw`insert into bookings ${raw(row())}`;
    await lib.drainFennecBookings();
    expect(await state()).toBe("none");
    filed = false;
    await raw`update bookings set fennec_due_at = '2026-01-01T00:00:00.000Z'`;
    await lib.drainFennecBookings();
    expect(await state()).toBe("pending");
    expect(await due()).not.toBeNull();
  });

  it("is said again while Fennec does not answer, and a change made meanwhile is not lost", async () => {
    await raw`insert into bookings ${raw(row())}`;
    fennec.mockImplementationOnce(async () => new Response(null, { status: 502 }));
    await lib.drainFennecBookings();
    expect(Date.parse((await due())!)).toBeGreaterThan(Date.now());

    await raw`update bookings set fennec_due_at = '2026-01-01T00:00:00.000Z'`;
    fennec.mockImplementationOnce(async () => {
      await raw`update bookings set status = 'cancelled', cancelled_by = 'guest', fennec_due_at = '2026-01-02T00:00:00.000Z'`;
      return new Response(JSON.stringify({ filed: true }), { headers: { [SUITE_DOOR_HEADER]: "1" } });
    });
    await lib.drainFennecBookings();
    await lib.drainFennecBookings();
    expect(heard.at(-1)).toMatchObject({ status: "cancelled", cancelledBy: "guest" });
  });
});

describe("a held meeting names the booking it was", () => {
  it("by its calendar event, else by its own video link, and no other meeting's", async () => {
    const { bookingOf } = await import("./crm-outbox");
    await raw`insert into bookings ${raw({ id: "bk_held", type_id: "bt_1", user_id: "u_ruth", org_id: "org_example_test", title: "Site visit", starts_at: "2027-01-05T10:00:00.000Z", ends_at: "2027-01-05T10:30:00.000Z", guest_name: "Ana", guest_email: "ana@northwind.example", status: "confirmed", event_id: "ev1", meeting_url: "https://meet.example.test/a", cancel_token_hash: "h_held" })}`;
    const of = (calendarEventId?: string, meetingUrl = "") => bookingOf({ orgId: "org_example_test", calendarEventId, meetingUrl });
    expect(await of("ev1:2027-01-05T11:00:00Z")).toBe("bk_held");
    expect(await of(undefined, "https://meet.example.test/a")).toBe("bk_held");
    expect(await of("ev2:2027-01-05T10:00:00Z", "https://meet.example.test/b")).toBeNull();
    expect(await of()).toBeNull();
  });
});
