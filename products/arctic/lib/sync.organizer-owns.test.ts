import { describe, it, expect, beforeEach, vi } from "vitest";
import type { UpcomingEvent } from "./calendar";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));

/**
 * The organizer owns the call ("HOG prep"). A teammate's sync
 * imported an internal call first, so the row was theirs; the organizer's own
 * sync was then deduped away. The owner could not send the bot (not the
 * organizer) and the organizer could not switch recording on (not the owner),
 * so nobody could record it. The organizer's sync now takes the row over.
 */
const state = vi.hoisted(() => ({
  events: [] as unknown[],
  claimed: null as unknown,
  written: [] as Record<string, unknown>[],
  bots: 0,
}));

vi.mock("./calendar-provider", () => ({
  getValidAccessToken: async () => "token_test",
  listUpcomingMeetEventsFor: async () => ({ events: state.events, truncated: false }),
}));

vi.mock("./db", () => ({
  getDb: () => null,
  claimUpcomingDispatch: async () => true,
  getPeopleImagesRefreshedAt: async () => null,
  getUsersByEmails: async () => [],
  isUniqueViolation: () => false,
  listCalendarMeetingsForOwner: async () => [],
  listDeletedCalendarEvents: async () => [],
  listDueUpcomingMeetings: async () => [],
  listSyncConnections: async () => [],
  markStuckMeetingsFailed: async () => 0,
  // The slot is held whenever a teammate's row is there.
  orgCalendarMeetingExists: async () => state.claimed !== null,
  upcomingOrgCalendarMeeting: async () => state.claimed,
  reapStaleDispatchClaims: async () => 0,
  releaseDispatchClaim: async () => undefined,
  setCalendarLastSyncedAt: async () => undefined,
  upsertMeeting: async (m: Record<string, unknown>) => {
    state.written.push({ ...m });
  },
}));

vi.mock("./bot", async () => {
  const { detectPlatform } = await import("./meeting-url");
  return {
    detectPlatform,
    createBot: async () => {
      state.bots++;
      return { id: "bot_test", origin: "http://bot:8787" };
    },
  };
});

const { syncOneConnection } = await import("./sync");
type Conn = Parameters<typeof syncOneConnection>[0];

const ORGANIZER = "organizer@codefox.ai";
const INVITEE = "invitee@codefox.ai";
const URL = "https://meet.google.com/abc-defg-hij";
// Inside the dispatch window: the bot is due now.
const START = new Date(Date.now() + 60_000).toISOString();

function connFor(userId: string, email: string): Conn {
  return {
    userId,
    orgId: "org_codefox",
    provider: "google",
    googleEmail: email,
    refreshToken: "rt",
    accessToken: "at",
    tokenExpiry: null,
    autoJoin: true,
    autoJoinRule: "all",
    autoShareRule: null,
    lastSyncedAt: new Date(Date.now() - 60_000).toISOString(),
  } as unknown as Conn;
}

/** The same call, as one person's calendar returns it. */
function eventFor(selfEmail: string): UpcomingEvent {
  return {
    id: `evt_${selfEmail}`,
    status: "confirmed",
    title: "HOG prep",
    meetingUrl: URL,
    start: START,
    end: new Date(Date.parse(START) + 30 * 60_000).toISOString(),
    hasExternalGuest: false,
    organizerPrivate: false,
    organizer: { email: ORGANIZER, self: selfEmail === ORGANIZER },
    attendees: [ORGANIZER, INVITEE].map((email) => ({
      email,
      responseStatus: "accepted" as const,
      self: email === selfEmail,
      isOrgMember: true,
    })),
  };
}

/** The row the invitee's sync made first: theirs, and not the organizer's. */
const inviteesRow = {
  id: "m_hog",
  orgId: "org_codefox",
  createdBy: "u_invitee",
  status: "upcoming",
  botId: null,
  source: "calendar",
  visibility: "org",
  calendarEventId: `evt_${INVITEE}:${START}`,
  startedAt: START,
  durationSec: 1800,
  organizerEmail: ORGANIZER,
  organizerSelf: false,
  selfResponseStatus: "accepted",
  autoJoinOverride: "skip",
  title: "HOG prep",
  meetingUrl: URL,
  platform: "google_meet",
  invitedAttendees: [
    { email: ORGANIZER, responseStatus: "accepted", isOrgMember: true },
    { email: INVITEE, responseStatus: "accepted", isOrgMember: true },
  ],
  participants: [],
  rawNotes: "",
  enhancedNotes: null,
  summary: null,
  transcript: [],
} as unknown as Meeting;

beforeEach(() => {
  state.claimed = inviteesRow;
  state.written = [];
  state.bots = 0;
});

function connWithRule(rule: "all" | "none" | null): Conn {
  return { ...connFor("u_organizer", ORGANIZER), autoShareRule: rule } as Conn;
}

describe("the organizer's own auto-share rule on a row they take over", () => {
  it("applies while the visibility was the matrix's own: invitee had no rule, organizer says all", async () => {
    // The invitee's unanswered rule landed it private.
    state.claimed = { ...inviteesRow, visibility: "private", visibilitySource: "auto" } as unknown as Meeting;
    state.events = [eventFor(ORGANIZER)];
    await syncOneConnection(connWithRule("all"));
    const row = state.written.find((m) => m.id === "m_hog");
    expect(row?.createdBy).toBe("u_organizer");
    expect(row?.visibility).toBe("org");
  });

  it("keeps what a person chose by hand", async () => {
    state.claimed = { ...inviteesRow, visibility: "private", visibilitySource: "user" } as unknown as Meeting;
    state.events = [eventFor(ORGANIZER)];
    await syncOneConnection(connWithRule("all"));
    const row = state.written.find((m) => m.id === "m_hog");
    expect(row?.createdBy).toBe("u_organizer");
    expect(row?.visibility).toBe("private");
  });
});

describe("an internal call a teammate's sync imported first", () => {
  it("passes to the organizer when the organizer's calendar syncs", async () => {
    state.events = [eventFor(ORGANIZER)];
    const result = await syncOneConnection(connFor("u_organizer", ORGANIZER));
    const row = state.written.find((m) => m.id === "m_hog");
    expect(row?.createdBy).toBe("u_organizer");
    expect(row?.organizerSelf).toBe(true);
    // The organizer's own event, so their next sync reads it as their row.
    expect(row?.calendarEventId).toBe(`evt_${ORGANIZER}:${START}`);
    // The invitee's "don't record" was never theirs to decide.
    expect(row).not.toHaveProperty("autoJoinOverride");
    expect(result.updated).toBe(1);
    expect(result.created).toBe(0);
  });

  it("then gets the bot on the organizer's rule", async () => {
    state.events = [eventFor(ORGANIZER)];
    const result = await syncOneConnection(connFor("u_organizer", ORGANIZER));
    expect(state.bots).toBe(1);
    expect(result.dispatchedIds).toEqual(["m_hog"]);
  });

  it("stays put when the invitee's calendar syncs", async () => {
    state.events = [eventFor(INVITEE)];
    state.claimed = { ...inviteesRow, createdBy: "u_organizer", organizerSelf: true };
    const result = await syncOneConnection(connFor("u_invitee", INVITEE));
    expect(state.written).toHaveLength(0);
    expect(result.updated).toBe(0);
    expect(state.bots).toBe(0);
  });
});

describe("a call with an outside guest a teammate's sync imported first", () => {
  // The teammate may record a call with outside guests on their own rule; an
  // organizer whose rule is "none" must not take it over and leave it unrecorded.
  const GUEST = { email: "guest@example.com", responseStatus: "accepted" as const, isOrgMember: false };
  const externalRow = {
    ...inviteesRow,
    autoJoinOverride: undefined,
    invitedAttendees: [...inviteesRow.invitedAttendees!, GUEST],
  } as unknown as Meeting;

  it("stays the teammate's when the organizer's calendar syncs", async () => {
    state.claimed = externalRow;
    const ev = eventFor(ORGANIZER);
    state.events = [
      { ...ev, hasExternalGuest: true, attendees: [...(ev.attendees ?? []), { ...GUEST, self: false }] },
    ];
    const result = await syncOneConnection({ ...connFor("u_organizer", ORGANIZER), autoJoinRule: "none" } as Conn);
    expect(state.written.find((m) => m.id === "m_hog")).toBeUndefined();
    expect(result.updated).toBe(0);
    expect(state.bots).toBe(0);
  });
});
