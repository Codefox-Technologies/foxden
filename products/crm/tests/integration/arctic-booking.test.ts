import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bookingFile, bookingGuest } from "@codefox/shared/suite/fennec-messages.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import type { FennecBooking } from "@codefox/shared/contracts/arctic-fennec.ts";
import { responseBookingRef } from "@codefox/shared/contracts/response-booking.ts";
import { eq } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * A meeting booked through a link offered from a record, through the real doors and database: who a reference names,
 * who may ask, and the one entry on the timeline that moves and is cancelled with the booking.
 */
const SECRET = "arctic-fennec-booking-secret-0123456789abcdef";
process.env.ARCTIC_WEBHOOK_SECRET = SECRET;
const FORMS = "website-webhook-secret-0123456789abcdef";
process.env.WEBSITE_WEBHOOK_SECRET = FORMS;

describe("a meeting booked in Arctic is on the record it was offered from", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let lib: typeof import("@/modules/integrations/arctic/booking");
  let ask: ReturnType<typeof askerOf>;
  let contactId: string;
  let dealId: string;

  const stamp = Date.now().toString(36);
  const address = (who: string) => `${who}-${stamp}@northwind.test`;
  const send = async <A, B>(message: SuiteMessage<A, B>, data: A) => {
    const said = await ask("recall", message, data);
    if (!said.ok) throw new Error(JSON.stringify(said));
    return said.data;
  };
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const booking = (over: Partial<FennecBooking> = {}): FennecBooking => ({
    id: `bk_${newId("t").slice(2)}`,
    status: "booked",
    title: "Site visit",
    startsAt: inDays(3),
    endsAt: new Date(Date.parse(inDays(3)) + 1_800_000).toISOString(),
    host: { email: address("host"), name: "Ruth Calder" },
    guest: { email: address("ana"), name: "Ana Reyes" },
    note: null,
    cancelledBy: null,
    ref: null,
    shared: false,
    changedAt: new Date().toISOString(),
    ...over,
  });
  const entries = async (id: string) =>
    (await db.select().from(schema.activities)).filter((a) => (a.payload as { bookingId?: string } | null)?.bookingId === id);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    lib = await import("@/modules/integrations/arctic/booking");
    ask = askerOf((await import("@/app/api/suite/call/route")).POST, "fennec", { recall: SECRET });
    contactId = newId("ct");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Ana", lastName: "Reyes", email: address("ana"), normalizedEmail: address("ana") });
    const [stage] = await db.select().from(schema.pipelineStages).limit(1);
    dealId = newId("dl");
    await db.insert(schema.deals).values({ id: dealId, pipelineId: stage!.pipelineId, stageId: stage!.id, contactId, title: "Racking", status: "open" });
  });
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("names who a reference was made for", async () => {
    const ref = lib.bookingRefFor({ kind: "deal", id: dealId }, contactId);
    expect(await send(bookingGuest, { ref })).toEqual({ guest: { name: "Ana Reyes", email: address("ana") } });
  });

  it("attack: a reference changed to name another customer names nobody", async () => {
    const other = newId("ct");
    await db.insert(schema.contacts).values({ id: other, firstName: "Lee", lastName: "Far", email: address("lee"), normalizedEmail: address("lee") });
    const forged = lib.bookingRefFor({ kind: "deal", id: dealId }, contactId).replace(contactId, other);
    expect(await send(bookingGuest, { ref: forged })).toEqual({ guest: null });
    expect(await send(bookingFile, booking({ ref: forged, guest: { email: address("lee"), name: "Lee" } }))).toEqual({ filed: false });
  });

  it("is on the opportunity until it moves or is cancelled, as one entry, whatever address they booked with", async () => {
    const made = booking({ ref: lib.bookingRefFor({ kind: "deal", id: dealId }, contactId), guest: { email: "assistant@elsewhere.test", name: "Ana Reyes" } });
    expect(await send(bookingFile, made)).toEqual({ filed: true });
    await send(bookingFile, made);
    expect(await entries(made.id)).toMatchObject([{ kind: "meeting", dealId, contactId, title: "Site visit with Ruth Calder" }]);
    expect((await lib.nextMeeting(db, { contactId, dealId }))?.at.toISOString()).toBe(made.startsAt);

    const moved = { ...made, startsAt: inDays(5), endsAt: inDays(5.1), changedAt: new Date(Date.now() + 1000).toISOString() };
    await send(bookingFile, moved);
    await send(bookingFile, made); // A late copy of the first message undoes nothing.
    expect((await lib.nextMeeting(db, { contactId, dealId }))?.at.toISOString()).toBe(moved.startsAt);

    await send(bookingFile, { ...moved, status: "cancelled", cancelledBy: "guest", changedAt: new Date(Date.now() + 2000).toISOString() });
    const [gone, ...more] = await entries(made.id);
    expect(more).toEqual([]);
    expect(gone).toMatchObject({ kind: "system", title: expect.stringMatching(/was cancelled by Ana Reyes$/) });
    expect(await lib.nextMeeting(db, { contactId, dealId })).toBeNull();
  });

  it("made at the end of a form, is on the lead that response became, and waits for it", async () => {
    const { processWebsiteLead } = await import("@/modules/capture/service");
    const responseId = `rsp_${stamp}`;
    const ref = responseBookingRef(responseId, FORMS)!;
    // Booked before the lead has arrived: nobody is known yet, and nothing is filed on a guess.
    expect(await send(bookingGuest, { ref })).toEqual({ guest: null });
    const made = booking({ ref, guest: { email: address("new"), name: "Kit Okafor" } });
    expect(await send(bookingFile, made)).toEqual({ filed: false });

    await db.transaction((tx) => processWebsiteLead(tx, { name: "Kit Okafor", email: address("new"), message: "A quote, please", language: "en", pampasResponseId: responseId } as never));
    expect(await send(bookingGuest, { ref })).toEqual({ guest: { name: "Kit Okafor", email: address("new") } });
    expect(await send(bookingFile, made)).toEqual({ filed: true });
    const [lead] = await db.select().from(schema.leads).innerJoin(schema.contacts, eq(schema.contacts.id, schema.leads.contactId)).where(eq(schema.contacts.normalizedEmail, address("new")));
    expect(await entries(made.id)).toMatchObject([{ kind: "meeting", contactId: lead!.contacts.id }]);

    // They have a time to talk, so nobody is asked to write to them; cancelled, somebody is again, moved or not.
    const reply = async () => (await db.select().from(schema.tasks).where(eq(schema.tasks.contactId, lead!.contacts.id))).filter((t) => t.slaKind === "first_response").map((t) => t.dismissedAt === null);
    expect(await reply()).toEqual([false]);
    const later = (ms: number) => new Date(Date.now() + ms).toISOString();
    await send(bookingFile, { ...made, startsAt: inDays(6), endsAt: inDays(6.1), changedAt: later(1000) });
    expect(await reply()).toEqual([false]);
    await send(bookingFile, { ...made, status: "cancelled", cancelledBy: "guest", changedAt: later(2000) });
    expect(await reply()).toEqual([true]);
  });

  it("attack: a reference to a response sealed with any other secret names nobody", async () => {
    const forged = responseBookingRef(`rsp_${stamp}`, "another-secret-0123456789abcdef")!;
    expect(await send(bookingGuest, { ref: forged })).toEqual({ guest: null });
  });

  it("through any other link, is filed on the person by address only when the host shares their meetings", async () => {
    const kept = booking();
    expect(await send(bookingFile, kept)).toEqual({ filed: false });
    expect(await entries(kept.id)).toEqual([]);
    expect(await send(bookingFile, booking({ shared: true }))).toEqual({ filed: true });
    expect(await send(bookingFile, booking({ shared: true, guest: { email: "nobody@elsewhere.test", name: "No One" } }))).toEqual({ filed: false });
  });

  it("gives way to Arctic's own entry once held, on whom it was booked for, and leaves the booking beside it", async () => {
    const { processRecallMeeting } = await import("@/modules/capture/service");
    const { dealSignals } = await import("@/modules/deals/signals");
    const { sweepNotRecorded } = await import("@/modules/meetings/service");
    const ref = lib.bookingRefFor({ kind: "deal", id: dealId }, contactId);
    const [first, second] = [booking({ ref, startsAt: inDays(1) }), booking({ ref, startsAt: new Date(Date.parse(inDays(1)) + 900_000).toISOString() })];
    await send(bookingFile, first);
    await send(bookingFile, second);
    // Planned is not held: the opportunity has met nobody yet.
    expect(await dealSignals(db, dealId)).toMatchObject({ completedMeetings: 0, meetingsLast30d: 0, daysSinceLastMeeting: null });

    // It started over an hour late, joined from an address Fennec does not know.
    const meeting = { meetingId: `mt_${stamp}`, bookingId: first.id, title: "Site visit", startedAt: new Date(Date.parse(first.startsAt) + 4_000_000).toISOString(), durationSec: 1800, attendees: [{ email: "phone@elsewhere.test", external: true }] };
    const file = () => db.transaction((tx) => processRecallMeeting(tx, meeting as never));
    expect(await file()).toEqual({ matchedContacts: 1 });
    await file();
    await send(bookingFile, { ...first, changedAt: inDays(2) });
    expect(await entries(first.id)).toMatchObject([{ kind: "meeting", contactId, dealId, payload: { source: "recall" } }]);
    expect(await entries(second.id)).toHaveLength(1);

    // Nobody came to the second: a booking does not say otherwise.
    const at = new Date(Date.now() - 5 * 86_400_000);
    const missed = booking({ ref, startsAt: at.toISOString(), endsAt: at.toISOString() });
    await send(bookingFile, missed);
    const [{ id: brandId }] = (await db.select({ id: schema.brands.id }).from(schema.brands).limit(1)) as [{ id: string }];
    const leadId = newId("ld");
    await db.insert(schema.leads).values({ id: leadId, brandId, contactId, source: "website", status: "discovery_booked" });
    await db.insert(schema.discoveryMeetings).values({ id: newId("dm"), leadId, contactId, scheduledAt: at, bookedAt: at } as never);
    await sweepNotRecorded(db);
    expect((await db.select().from(schema.discoveryMeetings)).find((m) => m.leadId === leadId)).toMatchObject({ outcome: "not_recorded", suggestedOutcome: "no_show" });
  });
});
