import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./bot/fleet", () => ({
  botServiceUrls: () => ["http://bot-service:4000"],
  pickInstances: async () => ["http://bot-service:4000"],
  pickDispatch: async () => ({ urls: ["http://bot-service:4000"], allBusy: false }),
}));

/**
 * The hand-sent doors honour the same rule as auto-join: an internal call is
 * its organizer's to put the bot in (lib/auto-join.ts `organizerMustAgree`).
 */

const { dispatchNewMeeting, redispatchMeeting } = await import("./meeting-dispatch");

const ORIGINAL_ENV = { ...process.env };
const caller = { userId: "u_1", orgId: "org_1" };
const URL_ = "https://meet.google.com/abc-defg-hij";

const colleague = { email: "a@a.test", responseStatus: "accepted", isOrgMember: true };
const guest = { email: "g@x.test", responseStatus: "accepted", isOrgMember: false };

let fetched: number;
beforeEach(() => {
  process.env = { ...ORIGINAL_ENV };
  delete process.env.DATABASE_URL;
  process.env.PUBLIC_BASE_URL = "http://app:3000";
  process.env.APP_URL = "https://203.0.113.212:8441";
  process.env.BOT_SERVICE_URL = "http://bot-service:4000";
  fetched = 0;
  vi.stubGlobal("fetch", async () => {
    fetched++;
    return new Response(JSON.stringify({ id: "bot_1" }), { status: 200 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

describe("dispatchNewMeeting from the calendar popover", () => {
  it("refuses an internal call the sender does not organize", async () => {
    const r = await dispatchNewMeeting(caller, {
      meetingUrl: URL_,
      calendarEventId: "ev1:2026-11-10T09:00:00Z",
      invitedAttendees: [colleague],
      organizerSelf: false,
    });
    expect(r).toMatchObject({ ok: false, status: 403, reason: "not_organizer" });
    expect(fetched).toBe(0);
  });

  it("refuses when the popover does not say who organizes", async () => {
    const r = await dispatchNewMeeting(caller, {
      meetingUrl: URL_,
      calendarEventId: "ev1:2026-11-10T09:00:00Z",
      invitedAttendees: [colleague],
    });
    expect(r).toMatchObject({ ok: false, reason: "not_organizer" });
  });

  it("lets the organizer, and an external call, through", async () => {
    const mine = await dispatchNewMeeting(caller, {
      meetingUrl: URL_,
      calendarEventId: "ev1:2026-11-10T09:00:00Z",
      invitedAttendees: [colleague],
      organizerSelf: true,
    });
    expect(mine.ok).toBe(true);
    const external = await dispatchNewMeeting(caller, {
      meetingUrl: "https://meet.google.com/xyz-defg-hij",
      calendarEventId: "ev2:2026-11-10T10:00:00Z",
      invitedAttendees: [colleague, guest],
      organizerSelf: false,
    });
    expect(external.ok).toBe(true);
  });
});

describe("redispatchMeeting", () => {
  const row = (o: Record<string, unknown>) =>
    ({
      id: "m_1",
      orgId: "org_1",
      createdBy: "u_1",
      status: "upcoming",
      source: "calendar",
      meetingUrl: URL_,
      title: "Daily",
      botId: null,
      startedAt: new Date().toISOString(),
      durationSec: 1800,
      transcript: [],
      ...o,
    }) as never;

  it("refuses someone else's internal calendar call", async () => {
    const r = await redispatchMeeting(caller, row({ organizerSelf: false, invitedAttendees: [colleague] }), undefined);
    expect(r).toMatchObject({ ok: false, status: 403, reason: "not_organizer" });
    expect(fetched).toBe(0);
  });
});
