import { describe, it, expect, beforeEach, vi } from "vitest";
import type { UpcomingEvent } from "./calendar";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));

/**
 * A row the planner wants to move (a restore, or a reschedule) onto a slot
 * another row in the org already holds. The unique join-slot index refuses
 * that write, so the sync must not attempt it: the refusal used to repeat on
 * every tick, logged by Postgres as an ERROR each time.
 */
const state = vi.hoisted(() => ({
  events: [] as unknown[],
  existing: [] as unknown[],
  written: [] as Record<string, unknown>[],
  taken: false,
  asked: [] as unknown[][],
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
  listCalendarMeetingsForOwner: async () => state.existing,
  listDeletedCalendarEvents: async () => [],
  listDueUpcomingMeetings: async () => [],
  listSyncConnections: async () => [],
  markStuckMeetingsFailed: async () => 0,
  upcomingOrgCalendarMeeting: async () => null,
  orgCalendarMeetingExists: async (...args: unknown[]) => {
    state.asked.push(args);
    return state.taken;
  },
  reapStaleDispatchClaims: async () => 0,
  releaseDispatchClaim: async () => undefined,
  setCalendarLastSyncedAt: async () => undefined,
  upsertMeeting: async (m: Record<string, unknown>) => {
    state.written.push({ ...m });
  },
}));

vi.mock("./bot", async () => {
  const { detectPlatform } = await import("./meeting-url");
  return { detectPlatform, createBot: async () => ({ id: "bot_test", origin: "http://bot:8787" }) };
});

const { syncOneConnection } = await import("./sync");
type Conn = Parameters<typeof syncOneConnection>[0];

const OWNER = "owner@codefox.ai";
const URL = "https://meet.google.com/uzh-tjrr-drg";
const DAY = 24 * 60 * 60_000;
const OLD = new Date(Date.now() - 35 * DAY).toISOString();
const NEW = new Date(Date.now() - 28 * DAY).toISOString();

const conn = {
  userId: "u_owner",
  orgId: "org_codefox",
  provider: "google",
  googleEmail: OWNER,
  refreshToken: "rt",
  accessToken: "at",
  tokenExpiry: null,
  autoJoin: false,
  autoJoinRule: "none",
  autoShareRule: null,
} as unknown as Conn;

const event: UpcomingEvent = {
  id: "series_1",
  status: "confirmed",
  title: "Weekly sync",
  meetingUrl: URL,
  start: NEW,
  end: new Date(Date.parse(NEW) + 30 * 60_000).toISOString(),
  hasExternalGuest: false,
  organizerPrivate: false,
  organizer: { email: OWNER, self: true },
  attendees: [{ email: OWNER, responseStatus: "accepted", self: true, isOrgMember: true }],
};

const cancelledRow = {
  id: "m_old_instance",
  orgId: "org_codefox",
  createdBy: "u_owner",
  status: "cancelled",
  botId: null,
  source: "calendar",
  calendarEventId: `series_1:${OLD}`,
  startedAt: OLD,
  organizerSelf: true,
  title: "Weekly sync",
  meetingUrl: URL,
} as unknown as Meeting;

beforeEach(() => {
  state.events = [event];
  state.existing = [cancelledRow];
  state.written = [];
  state.asked = [];
  state.taken = false;
});

describe("a move onto a slot another row holds", () => {
  it("is not written, so the unique index never refuses it", async () => {
    state.taken = true;
    const result = await syncOneConnection(conn);
    expect(state.written.filter((m) => m.id === "m_old_instance")).toHaveLength(0);
    expect(result.updated).toBe(0);
    // The row being moved does not count against itself.
    expect(state.asked).toContainEqual(["org_codefox", URL, NEW, "m_old_instance"]);
  });

  it("is written when the slot is free (the restore still works)", async () => {
    const result = await syncOneConnection(conn);
    const moved = state.written.find((m) => m.id === "m_old_instance");
    expect(moved?.startedAt).toBe(NEW);
    expect(result.updated).toBe(1);
  });
});
