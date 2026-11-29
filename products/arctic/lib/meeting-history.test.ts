import { afterAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../tests/pg";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();

const { applySchema, upsertMeeting } = await import("./db");
const { formatPriorMeetings, priorMeetings, seriesKey } = await import("./meeting-history");

await applySchema();

function base(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: "org_codefox",
    createdBy: "usr_ellis",
    visibility: "org",
    title: "Daily standup",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: null,
    startedAt: "2026-08-13T09:00:00.000Z",
    durationSec: 900,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  };
}

const summary = (tldr: string): Meeting["summary"] => ({
  tldr,
  decisions: ["Ship the gateway behind a flag"],
  actionItems: [{ id: "act_1", text: "Draft the migration", owner: "Hugo", done: false }],
  topics: [],
});

afterAll(() => testDb.drop());

describe("seriesKey", () => {
  it("collapses Google's recurring instances onto their master event", () => {
    const monday = seriesKey({ calendarEventId: "abc123_20260810T090000Z:2026-08-10T09:00:00Z", title: "Daily" });
    const tuesday = seriesKey({ calendarEventId: "abc123_20260811T090000Z:2026-08-11T09:00:00Z", title: "Daily" });
    expect(monday).toBe(tuesday);
    expect(monday).toBe("cal:abc123");
  });

  it("keeps different calendar events apart, even with the same title", () => {
    expect(seriesKey({ calendarEventId: "abc123:x", title: "Sync" })).not.toBe(
      seriesKey({ calendarEventId: "zzz999:x", title: "Sync" })
    );
  });

  it("falls back to the title for meetings dispatched by hand", () => {
    expect(seriesKey({ title: "Daily Standup!" })).toBe(seriesKey({ title: "  daily   standup " }));
  });

  it("refuses to treat a generated placeholder title as a series", () => {
    expect(seriesKey({ title: "Google Meet meeting" })).toBeNull();
    expect(seriesKey({ title: "" })).toBeNull();
  });
});

describe("priorMeetings", () => {
  it("returns earlier summarized instances of the same series, newest first", async () => {
    const cal = (day: string) => `standup1_2026081${day}T090000Z:2026-08-1${day}T09:00:00Z`;
    await upsertMeeting(
      base("m_mon", { calendarEventId: cal("0"), startedAt: "2026-08-10T09:00:00.000Z", summary: summary("Monday: API keys") })
    );
    await upsertMeeting(
      base("m_tue", { calendarEventId: cal("1"), startedAt: "2026-08-11T09:00:00.000Z", summary: summary("Tuesday: DNS cutover") })
    );
    // Same series, but it hasn't happened yet — never history.
    await upsertMeeting(
      base("m_thu", { calendarEventId: cal("4"), startedAt: "2026-08-14T09:00:00.000Z", status: "upcoming" })
    );
    // A different meeting that merely shares the day.
    await upsertMeeting(
      base("m_client", { calendarEventId: "client9:x", title: "Client kickoff", startedAt: "2026-08-12T09:00:00.000Z", summary: summary("Kickoff") })
    );
    const today = base("m_today", { calendarEventId: cal("3"), startedAt: "2026-08-13T09:00:00.000Z" });
    await upsertMeeting(today);

    const prior = await priorMeetings(today);
    expect(prior.map((p) => p.id)).toEqual(["m_tue", "m_mon"]);
    expect(prior[0].tldr).toBe("Tuesday: DNS cutover");
    expect(prior[0].actionItems[0]).toBe("Draft the migration (Hugo)");
  });

  it("skips instances that were never summarized — a title is not an answer", async () => {
    await upsertMeeting(
      base("m_bare_past", { title: "Retro", startedAt: "2026-08-01T09:00:00.000Z" })
    );
    const today = base("m_bare_today", { title: "Retro", startedAt: "2026-08-13T09:00:00.000Z" });
    await upsertMeeting(today);

    expect(await priorMeetings(today)).toEqual([]);
  });

  it("caps how far back it reaches", async () => {
    for (const day of ["01", "02", "03", "04", "05"]) {
      await upsertMeeting(
        base(`m_cap_${day}`, {
          title: "Weekly planning",
          startedAt: `2026-07-${day}T09:00:00.000Z`,
          summary: summary(`Planning ${day}`),
        })
      );
    }
    const today = base("m_cap_now", { title: "Weekly planning", startedAt: "2026-08-13T09:00:00.000Z" });
    await upsertMeeting(today);

    expect(await priorMeetings(today)).toHaveLength(3);
    expect(await priorMeetings(today, { limit: 1 })).toHaveLength(1);
  });

  it("has no series for an ad-hoc call, so it reaches for nothing", async () => {
    const adhoc = base("m_adhoc", { title: "Google Meet meeting", calendarEventId: undefined });
    await upsertMeeting(adhoc);
    expect(await priorMeetings(adhoc)).toEqual([]);
  });
});

// The Ask tab answers whoever opened the meeting, and an org-visible meeting is
// opened by colleagues too. Before the viewer was passed, a colleague's Ask
// read recaps of the owner's PRIVATE earlier instances: their content, by
// another route.
describe("priorMeetings for a viewer", () => {
  const owner = { userId: "usr_ellis", email: "ellis@codefox.ai", role: "member" as const };
  const colleague = { userId: "usr_hugo", email: "hugo@codefox.ai", role: "member" as const };
  const series = (day: string, over: Partial<Meeting> = {}) =>
    base(`m_board_${day}`, {
      title: "Board prep",
      startedAt: `2026-08-0${day}T09:00:00.000Z`,
      summary: summary(`Board prep ${day}`),
      ...over,
    });

  it("leaves the owner's private instances out of a colleague's history, and keeps them in the owner's", async () => {
    await upsertMeeting(series("1"));
    await upsertMeeting(series("2", { visibility: "private" }));
    const today = series("9", { summary: null });
    await upsertMeeting(today);

    expect((await priorMeetings(today, { viewer: colleague })).map((p) => p.id)).toEqual(["m_board_1"]);
    expect((await priorMeetings(today, { viewer: owner })).map((p) => p.id)).toEqual(["m_board_2", "m_board_1"]);
    // The in-call path passes no viewer and is unchanged: the owner's history.
    expect((await priorMeetings(today)).map((p) => p.id)).toEqual(["m_board_2", "m_board_1"]);
  });

  it("keeps a private instance the colleague was invited to", async () => {
    await upsertMeeting(
      base("m_review_1", {
        title: "Design review",
        visibility: "private",
        startedAt: "2026-08-01T09:00:00.000Z",
        summary: summary("Review 1"),
        invitedAttendees: [
          { email: "hugo@codefox.ai", displayName: "Hugo", responseStatus: "accepted", isOrgMember: true },
        ],
      })
    );
    const today = base("m_review_9", { title: "Design review", startedAt: "2026-08-09T09:00:00.000Z" });
    await upsertMeeting(today);

    expect((await priorMeetings(today, { viewer: colleague })).map((p) => p.id)).toEqual(["m_review_1"]);
  });

  it("never adds a meeting the owner cannot see, even one the colleague can", async () => {
    // The colleague's own private "Retro planning": theirs to read, but the
    // owner cannot open it, so it is not this meeting's history.
    await upsertMeeting(
      base("m_retro_mine", {
        title: "Retro planning",
        createdBy: "usr_hugo",
        visibility: "private",
        startedAt: "2026-08-01T09:00:00.000Z",
        summary: summary("Hugo's own retro"),
      })
    );
    const today = base("m_retro_9", { title: "Retro planning", startedAt: "2026-08-09T09:00:00.000Z" });
    await upsertMeeting(today);

    expect(await priorMeetings(today, { viewer: colleague })).toEqual([]);
  });
});

describe("formatPriorMeetings", () => {
  it("is empty when there is no history, so callers can concatenate blindly", () => {
    expect(formatPriorMeetings([])).toBe("");
  });

  it("dates every recap, which is what stops last week reading as today", () => {
    const block = formatPriorMeetings([
      {
        id: "m_1",
        title: "Daily standup",
        startedAt: "2026-08-11T09:00:00.000Z",
        tldr: "DNS cutover done",
        decisions: ["Keep the 301"],
        actionItems: ["Chase the invoice (Ellis)"],
      },
    ]);
    expect(block).toContain("2026-08-11");
    expect(block).toContain("Decisions: Keep the 301");
    expect(block).toContain("Actions: Chase the invoice (Ellis)");
  });
});
