import { describe, it, expect, beforeEach, vi } from "vitest";
import type { CalendarEventAttendee, UpcomingEvent } from "./calendar";
import type { Meeting } from "./types";

// `lib/sync.ts` opens with `import "server-only"`. Stub the guard rather than
// weaken the source — same pattern as people-images.test.ts.
vi.mock("server-only", () => ({}));

/**
 * What the import path decided, per run: every `upsertMeeting` the sync wrote.
 * `vi.hoisted` so the `vi.mock` factories below (themselves hoisted) can see it.
 */
const state = vi.hoisted(() => ({
  events: [] as unknown[],
  existing: [] as unknown[],
  written: [] as Record<string, unknown>[],
}));

// Neither provider is reachable from a unit test; feed the fetch's output
// directly. The mocked module is the dispatcher `lib/sync.ts` actually talks
// to — which is also what lets the same fixtures stand in for either provider:
// everything below this line is `UpcomingEvent`, the neutral DTO Google and
// Microsoft both map onto before the sync engine sees an event.
vi.mock("./calendar-provider", () => ({
  getValidAccessToken: async () => "token_test",
  listUpcomingMeetEventsFor: async () => ({ events: state.events, truncated: false }),
}));

// Only the handful of db functions `lib/sync.ts` imports. `upsertMeeting` is
// the assertion surface; everything else is the quietest answer that lets the
// import pass run (no dedupe hit, no unique violation, no dispatch).
vi.mock("./db", () => ({
  // `getOrgSettings` (via syncOneConnection) asks for a handle to read the
  // org's default sharing level. These fixtures have no database, and null is
  // exactly what a no-DB install returns — so the settings module falls back
  // to the built-in default, which is the `org` these cases already assume.
  getDb: () => null,
  claimUpcomingDispatch: async () => false,
  getPeopleImagesRefreshedAt: async () => null,
  getUsersByEmails: async () => [],
  isUniqueViolation: () => false,
  listCalendarMeetingsForOwner: async () => state.existing,
  listDeletedCalendarEvents: async () => [],
  listDueUpcomingMeetings: async () => [],
  listSyncConnections: async () => [],
  markStuckMeetingsFailed: async () => 0,
  orgCalendarMeetingExists: async () => false,
  upcomingOrgCalendarMeeting: async () => null,
  reapStaleDispatchClaims: async () => 0,
  releaseDispatchClaim: async () => undefined,
  setCalendarLastSyncedAt: async () => undefined,
  upsertMeeting: async (m: Record<string, unknown>) => {
    state.written.push({ ...m });
  },
}));

// `detectPlatform` is pure (lib/meeting-url); `createBot` must never fire on
// this path — every fixture starts days out, well outside the dispatch window.
vi.mock("./bot", async () => {
  const { detectPlatform } = await import("./meeting-url");
  return {
    detectPlatform,
    createBot: async () => {
      throw new Error("createBot must not be called by the import path");
    },
  };
});

const { syncOneConnection } = await import("./sync");
type Conn = Parameters<typeof syncOneConnection>[0];

const OWNER = "owner@codefox.ai";
/** Far enough out that `shouldDispatch` never says yes — this is an import test. */
const START = new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString();

function conn(overrides: Partial<Conn> = {}): Conn {
  return {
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
    ...overrides,
  } as Conn;
}

function attendee(
  email: string,
  overrides: Partial<CalendarEventAttendee> = {},
): CalendarEventAttendee {
  return {
    email,
    responseStatus: "accepted",
    self: false,
    isOrgMember: email.endsWith("@codefox.ai"),
    ...overrides,
  };
}

const SELF = attendee(OWNER, { self: true });

function event(overrides: Partial<UpcomingEvent> = {}): UpcomingEvent {
  return {
    id: "evt_1",
    status: "confirmed",
    title: "Weekly sync",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    start: START,
    hasExternalGuest: false,
    organizerPrivate: false,
    organizer: { email: OWNER, self: true },
    attendees: [SELF],
    ...overrides,
  };
}

/** Run one import pass and return the single row it materialized. */
async function importOne(ev: UpcomingEvent, c: Conn): Promise<Meeting> {
  state.events = [ev];
  state.existing = [];
  state.written = [];
  const result = await syncOneConnection(c);
  expect(result.created).toBe(1);
  expect(state.written).toHaveLength(1);
  return state.written[0] as unknown as Meeting;
}

/** The event shapes the matrix distinguishes, by the row they belong to. */
const SHAPES: { name: string; ev: UpcomingEvent }[] = [
  { name: "solo focus block", ev: event({ attendees: [SELF] }) },
  {
    name: "one org peer",
    ev: event({ attendees: [SELF, attendee("peer@codefox.ai")] }),
  },
  {
    name: "externals only",
    ev: event({ attendees: [SELF, attendee("client@acme.com")], hasExternalGuest: true }),
  },
  {
    name: "org peers and externals",
    ev: event({
      attendees: [SELF, attendee("peer@codefox.ai"), attendee("client@acme.com")],
      hasExternalGuest: true,
    }),
  },
  {
    name: "organized from outside the domain",
    ev: event({
      organizer: { email: "host@acme.com", self: false },
      attendees: [SELF, attendee("host@acme.com")],
      hasExternalGuest: true,
    }),
  },
  { name: "flagged private by its organizer", ev: event({ organizerPrivate: true }) },
];

beforeEach(() => {
  state.events = [];
  state.existing = [];
  state.written = [];
});

describe("materializeMeeting — never-answered rule (existing users see no change)", () => {
  for (const { name, ev } of SHAPES) {
    it(`imports a ${name} as private when the share rule is null`, async () => {
      const m = await importOne(ev, conn({ autoShareRule: null }));
      expect(m.visibility).toBe("private");
    });
  }
});

describe("materializeMeeting — rule none", () => {
  it("stays private even with org peers on the invite", async () => {
    const m = await importOne(
      event({ attendees: [SELF, attendee("peer@codefox.ai")] }),
      conn({ autoShareRule: "none" }),
    );
    expect(m.visibility).toBe("private");
  });
});

describe("materializeMeeting — rule internal", () => {
  it("imports a meeting with one org peer as org-visible", async () => {
    const m = await importOne(
      event({ attendees: [SELF, attendee("peer@codefox.ai")] }),
      conn({ autoShareRule: "internal" }),
    );
    expect(m.visibility).toBe("org");
  });

  it("imports a mixed org-and-external invite as org-visible (externality never decides)", async () => {
    const m = await importOne(
      event({
        attendees: [SELF, attendee("peer@codefox.ai"), attendee("client@acme.com")],
        hasExternalGuest: true,
      }),
      conn({ autoShareRule: "internal" }),
    );
    expect(m.visibility).toBe("org");
  });

  it("imports an externals-only call as private", async () => {
    const m = await importOne(
      event({ attendees: [SELF, attendee("client@acme.com")], hasExternalGuest: true }),
      conn({ autoShareRule: "internal" }),
    );
    expect(m.visibility).toBe("private");
  });

  it("fails to private when the owner cannot be identified in the event at all", async () => {
    // The Microsoft alias case. Graph flags no attendee as `self`, so self is
    // inferred by matching the stored account address; when the owner's own row
    // carries a same-domain ALIAS it matches nothing, and `/me` cannot help — it
    // returns the primary SMTP and one UPN, never proxyAddresses. Without the
    // guard the owner counts as his own org peer and this solo meeting is shared
    // at the org level, permanently, since visibility is decided once at import.
    const m = await importOne(
      event({
        attendees: [attendee("j.smith@codefox.ai")], // the owner, under an alias
        organizer: { email: "j.smith@codefox.ai", self: false },
      }),
      conn({ autoShareRule: "internal" }),
    );
    expect(m.visibility).toBe("private");
  });

  it("still counts real peers when the owner is identified only as organizer", async () => {
    // The guard must not over-privatize: no attendee row is flagged self, but the
    // organizer is, so the owner IS identified and the peer is real.
    const m = await importOne(
      event({
        attendees: [attendee("peer@codefox.ai")],
        organizer: { email: OWNER, self: true },
      }),
      conn({ autoShareRule: "internal" }),
    );
    expect(m.visibility).toBe("org");
  });

  it("counts org peers excluding the owner's own attendee row (solo stays private)", async () => {
    const m = await importOne(event({ attendees: [SELF] }), conn({ autoShareRule: "internal" }));
    expect(m.visibility).toBe("private");
  });
});

describe("materializeMeeting — rule all", () => {
  it("imports a solo focus block as org-visible", async () => {
    const m = await importOne(event({ attendees: [SELF] }), conn({ autoShareRule: "all" }));
    expect(m.visibility).toBe("org");
  });

  it("keeps an organizer-flagged-private event private", async () => {
    const m = await importOne(
      event({ organizerPrivate: true, attendees: [SELF, attendee("peer@codefox.ai")] }),
      conn({ autoShareRule: "all" }),
    );
    expect(m.visibility).toBe("private");
  });
});

describe("materializeMeeting — ingest-time provenance", () => {
  it("persists organizerPrivate and visibilitySource on the row", async () => {
    const m = await importOne(
      event({ organizerPrivate: true }),
      conn({ autoShareRule: "internal" }),
    );
    expect(m.organizerPrivate).toBe(true);
    expect(m.visibilitySource).toBe("auto");
  });

  it("records organizerPrivate false when the organizer set no flag", async () => {
    const m = await importOne(event(), conn({ autoShareRule: "internal" }));
    expect(m.organizerPrivate).toBe(false);
  });
});

describe("materializeMeeting — provider neutrality", () => {
  // The standing proof that auto-join and auto-share are fed by ONE neutral
  // DTO. It costs four assertions precisely because it can: this file builds
  // `UpcomingEvent`s directly and never speaks a Google or a Graph payload, so
  // switching `provider` changes nothing the sync engine can observe. If a
  // provider-shaped fact ever leaks past `lib/calendar-provider.ts` into the
  // import path, this is the test that goes red.
  it("materializes a Microsoft connection's event exactly as a Google one", async () => {
    const ev = event({ attendees: [SELF, attendee("peer@codefox.ai")] });
    const google = await importOne(ev, conn({ autoShareRule: "internal" }));
    const microsoft = await importOne(
      ev,
      conn({ provider: "microsoft", autoShareRule: "internal" }),
    );
    expect(microsoft.visibility).toBe(google.visibility);
    expect(microsoft.calendarEventId).toBe(google.calendarEventId);
  });
});

describe("refreshMeeting — no retro-promotion", () => {
  it("leaves an already-private row private when an org peer joins the invite later", async () => {
    const row: Meeting = {
      id: "m_existing",
      orgId: "org_codefox",
      createdBy: "u_owner",
      visibility: "private",
      source: "calendar",
      calendarEventId: `evt_1:${START}`,
      title: "Weekly sync",
      platform: "google_meet",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      botId: null,
      startedAt: START,
      durationSec: 0,
      status: "upcoming",
      participants: [],
      invitedAttendees: [],
      rawNotes: "",
      enhancedNotes: null,
      summary: null,
      transcript: [],
    };
    state.events = [
      // Renamed (so the planner emits an update) AND now carrying an org peer.
      event({ title: "Weekly sync (renamed)", attendees: [SELF, attendee("peer@codefox.ai")] }),
    ];
    state.existing = [row];
    state.written = [];

    const result = await syncOneConnection(conn({ autoShareRule: "internal" }));

    expect(result.created).toBe(0);
    expect(result.updated).toBe(1);
    expect(state.written).toHaveLength(1);
    const next = state.written[0] as unknown as Meeting;
    expect(next.title).toBe("Weekly sync (renamed)");
    expect(next.visibility).toBe("private");
    // The matrix never runs on an existing row, so it never stamps provenance
    // onto one either.
    expect(next.visibilitySource).toBeUndefined();
  });
});
