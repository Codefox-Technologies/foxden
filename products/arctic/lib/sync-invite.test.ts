import { expect, it, vi } from "vitest";
import type { UpcomingEvent } from "./calendar-shared";
import { inviteKey, planEventSync, type ExistingCalRow } from "./sync-plan";

vi.mock("server-only", () => ({}));
const { occurrencesIn } = await import("./calendar-ics");

/**
 * The notetaker goes to the link the invite has now, a guest added late is on the meeting, a guest list
 * corrected by hand is left alone, and moving a one-off event of a calendar link keeps the row its owner said
 * "don't record" on.
 */

const START = "2027-03-01T15:00:00.000Z";
const guest = (email: string) => ({ email, self: false, isOrgMember: email.endsWith("@a.test"), responseStatus: "needsAction" as const });

const event = (over: Partial<UpcomingEvent> = {}): UpcomingEvent => ({
  id: "ev1",
  title: "Kick-off",
  meetingUrl: "https://meet.google.com/aaa-bbbb-ccc",
  start: START,
  end: "2027-03-01T15:30:00.000Z",
  status: "confirmed",
  hasExternalGuest: false,
  attendees: [guest("bob@a.test")],
  organizerPrivate: false,
  ...over,
});

const row = (from: UpcomingEvent, over: Partial<ExistingCalRow> = {}): ExistingCalRow => ({
  id: "m1",
  calendarEventId: `${from.id}:${from.start}`,
  status: "upcoming",
  botId: null,
  startedAt: from.start,
  title: from.title,
  meetingUrl: from.meetingUrl,
  inviteKey: inviteKey(from),
  ...over,
});

const plan = (ev: UpcomingEvent, existing: ExistingCalRow) => planEventSync([ev], [existing], { truncated: false, nowMs: Date.parse(START) - 3_600_000 });
const untouched = { creates: [], updates: [], cancels: [] };

it("takes the new link, a guest added late and a new length, and nothing else", () => {
  const before = event();
  expect(plan(before, row(before))).toEqual(untouched);
  for (const change of [
    { meetingUrl: "https://zoom.us/j/123456789" },
    { attendees: [guest("bob@a.test"), guest("client@example.com")] },
    { end: "2027-03-01T16:00:00.000Z" },
  ]) {
    expect(plan(event(change), row(before)).updates).toHaveLength(1);
  }
  // The same people in another order, and an answer from one of them.
  const two = event({ attendees: [guest("bob@a.test"), guest("eve@a.test")] });
  const answered = event({ attendees: [{ ...guest("Eve@a.test"), responseStatus: "accepted" }, guest("bob@a.test")] });
  expect(plan(answered, row(two))).toEqual(untouched);
});

it("leaves a row from before the key alone while its link is the same", () => {
  const ev = event();
  expect(plan(ev, row(ev, { inviteKey: undefined }))).toEqual(untouched);
  expect(plan(event({ meetingUrl: "https://zoom.us/j/1" }), row(ev, { inviteKey: undefined })).updates).toHaveLength(1);
});

const feed = (start: string) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//t//t//EN",
    "BEGIN:VEVENT",
    "UID:one@a.test",
    `DTSTART:${start}`,
    "DURATION:PT30M",
    "SUMMARY:Kick-off",
    "LOCATION:https://meet.google.com/aaa-bbbb-ccc",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
const read = (start: string) => {
  const o = occurrencesIn(feed(start), Date.parse("2027-02-01T00:00:00Z"), Date.parse("2027-04-01T00:00:00Z"))[0];
  return event({ id: o.id, formerId: o.formerId, start: o.start, end: o.end, attendees: [] });
};

it("keeps the row of a one-off event of a calendar link when it moves", () => {
  const before = read("20270301T150000Z");
  const moved = read("20270301T153000Z");
  const result = plan(moved, row(before));
  expect(result).toMatchObject({ creates: [], cancels: [], updates: [{ row: { id: "m1" } }] });
});

it("knows a row and a delete kept under the event's former id", () => {
  const ev = read("20270301T150000Z");
  const old = row(ev, { calendarEventId: `${ev.formerId}:${ev.start}` });
  expect(plan(ev, old)).toMatchObject({ creates: [], cancels: [], updates: [{ row: { id: "m1" } }] });
  const deleted = new Map([[ev.formerId!, { startedAt: ev.start, finished: false }]]);
  expect(planEventSync([ev], [], { truncated: false, deleted })).toEqual(untouched);
});
