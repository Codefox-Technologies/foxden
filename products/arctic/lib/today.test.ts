import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { agreedSubject, dayIn, todayItemSchema } from "@codefox/shared/contracts/today.ts";
import { createTestDatabase } from "../tests/pg";
import { actionItemId } from "./action-items";
import type { CalendarEvent } from "./calendar-shared";
import type { ActionItem, InvitedAttendee, Meeting } from "./types";

/** From the real store and its own access rule. */
vi.mock("server-only", () => ({}));
vi.stubEnv("AUTH_SECRET", "test-secret-for-calendar-tokens-0123456789");

const testDb = await createTestDatabase();
const db = await import("./db");
const { saveOwnEvents } = await import("./calendar-events");
const { meetingsToday, tickActionItem } = await import("./today");
await db.applySchema();
const sql = db.getDb()!;
afterAll(() => testDb.drop());

const NOW = new Date("2026-12-22T12:00:00Z");
const invite = (who: string, over: Partial<InvitedAttendee> = {}): InvitedAttendee => ({ email: `${who}@acme.test`, displayName: who, responseStatus: "accepted", isOrgMember: true, ...over });
const agreed = (text: string, due: string | undefined, who = "ada", done = false): ActionItem => ({ id: actionItemId(text), text, owner: who, ownerEmail: `${who}@acme.test`, due, done });
const add = (id: string, over: Partial<Meeting> & { items?: ActionItem[] } = {}) => {
  const { items, ...rest } = over;
  return db.upsertMeeting({
    id, orgId: "org_acme", createdBy: "u_sam", title: id, platform: "google_meet", meetingUrl: `https://meet.google.com/${id}`, botId: null, startedAt: "2026-12-22T09:00:00.000Z",
    durationSec: 0, status: "upcoming", participants: [], rawNotes: "", enhancedNotes: null, transcript: [], visibility: "org",
    summary: items ? { tldr: "", decisions: [], topics: [], actionItems: items } : null, ...rest,
  } as Meeting);
};
const today = async (user: string, zone = "UTC") => (await meetingsToday({ user, day: dayIn(zone, NOW) })).items;

beforeAll(async () => {
  await sql`insert into organizations (id, domain, name) values ('org_acme', 'acme.test', 'Acme')`;
  for (const who of ["ada", "sam"]) await sql`insert into users (id, email, name, org_id, role) values (${`u_${who}`}, ${`${who}@acme.test`}, ${who}, 'org_acme', 'admin')`;
});

describe("a person's day in Arctic", () => {
  it("is the meetings that are theirs, not every one a colleague shares, and none they may not open", async () => {
    await add("m_invited", { invitedAttendees: [invite("sam"), invite("ada")] });
    await add("m_own", { createdBy: "u_ada", startedAt: "2026-12-22T15:00:00.000Z" });
    await add("m_shared");
    await add("m_private", { visibility: "private", invitedAttendees: [invite("ada")], items: [agreed("Keep this quiet", "2026-12-20")] });
    await add("m_declined", { invitedAttendees: [invite("ada", { responseStatus: "declined" })] });
    await add("m_cancelled", { status: "cancelled", invitedAttendees: [invite("ada")] });
    const items = await today("u_ada");
    expect(items.map((i) => i.id).sort()).toEqual(["m_invited", "m_own"]);
    expect(items.find((i) => i.id === "m_invited")).toMatchObject({ kind: "meeting", detail: "sam", at: "2026-12-22T09:00:00.000Z", due: null });
    await sql`update users set deactivated_at = now() where id = 'u_ada'`;
    expect(await today("u_ada")).toEqual([]);
    await sql`update users set deactivated_at = null where id = 'u_ada'`;
  });

  it("has what else is on their own calendar at a time that day, and nobody else's", async () => {
    await db.upsertCalendarConnection({ userId: "u_sam", orgId: "org_acme", googleEmail: "sam@acme.test", refreshToken: "r", accessToken: null, tokenExpiry: null, autoJoin: false });
    const event = (id: string, start: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
      id, title: id, start, end: start, htmlLink: "", location: "Room 4", organizer: { email: "", self: false }, attendees: [], isAllDay: false, status: "confirmed", busy: true, private: false, ...over,
    });
    await add("m_sams", { startedAt: "2026-12-22T10:00:00.000Z", calendarEventId: "ev_call:2026-12-22T10:00:00.000Z" });
    await saveOwnEvents("u_sam", {
      readAt: NOW.getTime(), from: 0, truncated: false, truncatedPast: false,
      events: [event("ev_lunch", "2026-12-22T13:00:00.000Z"), event("ev_call", "2026-12-22T10:00:00.000Z"), event("ev_next", "2026-12-23T13:00:00.000Z"), event("ev_holiday", "2026-12-22", { end: "2026-12-23", isAllDay: true })],
    });
    const mine = (await today("u_sam")).filter((i) => i.id.startsWith("event:") || i.id === "m_sams");
    expect(mine.map((i) => [i.title, i.detail, i.at])).toEqual([["m_sams", null, "2026-12-22T10:00:00.000Z"], ["ev_lunch", "Room 4", "2026-12-22T13:00:00.000Z"]]);
    for (const item of mine) expect(todayItemSchema.safeParse({ overdue: false, ...item }).success).toBe(true);
    expect((await today("u_ada")).filter((i) => i.id.startsWith("event:"))).toEqual([]);
  });

  it("follows the day of the zone sent", async () => {
    await add("m_late", { createdBy: "u_ada", startedAt: "2026-12-22T21:00:00.000Z" });
    const has = async (zone: string) => (await today("u_ada", zone)).some((i) => i.id === "m_late");
    expect(await has("UTC")).toBe(true);
    expect(await has("Asia/Dubai")).toBe(false);
  });

  it("holds the open items given to them and due by then, named as Fennec names its task from one", async () => {
    await add("m_past", { startedAt: "2026-12-10T09:00:00.000Z", items: [
      agreed("Send the deck.", "2026-12-20"), agreed("Book the room", "2026-12-22"), agreed("Later", "2026-12-23"), agreed("No date", undefined),
      agreed("Ticked", "2026-12-20", "ada", true), agreed("Sam's own", "2026-12-20", "sam"),
    ] });
    const items = (await today("u_ada")).filter((i) => i.kind === "action_item");
    expect(items.map((i) => [i.title, i.due])).toEqual([["Send the deck.", "2026-12-20"], ["Book the room", "2026-12-22"]]);
    expect(items[0]).toMatchObject({ detail: "m_past", of: agreedSubject("m_past", "da00cdb9e550") });
  });

  it("ticks an item off as the meeting's page does, only for whom it was given to and may open it", async () => {
    await add("m_tick", { startedAt: "2026-12-10T09:00:00.000Z", items: [agreed("Send the deck.", "2026-12-20"), agreed("Call Dana", "2026-12-20"), agreed("Sam's part", "2026-12-20", "sam")] });
    await add("m_shut", { startedAt: "2026-12-10T09:00:00.000Z", visibility: "private", items: [agreed("Quiet", "2026-12-20")] });
    const id = (text: string, meeting = "m_tick") => `${meeting}:${actionItemId(text)}`;
    const open = async () => (await today("u_ada")).filter((i) => i.detail === "m_tick").map((i) => i.title);
    expect((await today("u_ada")).find((i) => i.id === id("Call Dana"))?.can).toEqual(["done"]);

    expect(await tickActionItem({ user: "u_ada", id: id("Sam's part"), done: true })).toBeNull();
    expect(await tickActionItem({ user: "u_ada", id: id("Quiet", "m_shut"), done: true })).toBeNull();
    expect(await tickActionItem({ user: "u_sam", id: id("Call Dana"), done: true })).toBeNull();
    expect(await tickActionItem({ user: "u_nobody", id: id("Call Dana"), done: true })).toBeNull();

    // Two at once on one meeting: neither is lost.
    const both = await Promise.all(["Send the deck.", "Call Dana"].map((text) => tickActionItem({ user: "u_ada", id: id(text), done: true })));
    expect(both.map((one) => one?.changed)).toEqual([[id("Send the deck.")], [id("Call Dana")]]);
    expect(await open()).toEqual([]);
    expect(await tickActionItem({ user: "u_ada", id: id("Call Dana"), done: true })).toMatchObject({ changed: [] });

    expect(await tickActionItem({ user: "u_ada", id: id("Send the deck."), done: false })).toMatchObject({ changed: [id("Send the deck.")] });
    expect(await open()).toEqual(["Send the deck."]);
    // The name Fennec's task shares with it.
    const of = agreedSubject("m_tick", "da00cdb9e550");
    expect(await tickActionItem({ user: "u_sam", of, done: true })).toEqual({ changed: [], of });
    expect(await tickActionItem({ user: "u_ada", of, done: true })).toEqual({ changed: [id("Send the deck.")], of });
    expect(await open()).toEqual([]);
  });
});
