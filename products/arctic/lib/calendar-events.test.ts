import { afterEach, describe, expect, it, vi } from "vitest";

// `lib/calendar.ts` starts with `import "server-only"` because it holds
// OAuth secrets. Stub that guard so vitest can import the module — same
// pattern as `lib/bot-stop.test.ts`.
vi.mock("server-only", () => ({}));

const { listAllUpcomingEvents, listUpcomingMeetEvents } = await import("./calendar");

interface FetchCall {
  url: string;
  headers: Record<string, string>;
}

/**
 * Stub `fetch` and record every call. `respond` decides what each request
 * returns — a plain object gets JSON-serialized into a 200; passing a `Response`
 * lets a test send a non-200 to exercise the error branch.
 */
function stubFetch(respond: () => object | Response): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init?.headers ?? {})) headers[k] = String(v);
    calls.push({ url: String(input), headers });
    const out = respond();
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const OWN_DOMAIN = "codefox.ai";
const NOW = new Date("2026-07-17T12:00:00.000Z").getTime();

describe("listUpcomingMeetEvents — request", () => {
  it("spans a 7-day window by default: timeMin = now-60s, timeMax = now+7d", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const calls = stubFetch(() => ({ items: [] }));

    await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events",
    );
    expect(url.searchParams.get("singleEvents")).toBe("true");
    expect(url.searchParams.get("orderBy")).toBe("startTime");
    expect(url.searchParams.get("maxResults")).toBe("250");
    expect(url.searchParams.get("showDeleted")).toBe("true");
    expect(url.searchParams.get("timeMin")).toBe(new Date(NOW - 60_000).toISOString());
    expect(url.searchParams.get("timeMax")).toBe(
      new Date(NOW + 7 * 24 * 60 * 60_000).toISOString(),
    );
  });

  it("honors an overridden lookaheadDays", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const calls = stubFetch(() => ({ items: [] }));

    await listUpcomingMeetEvents("tok", OWN_DOMAIN, { lookaheadDays: 3 });

    const url = new URL(calls[0].url);
    expect(url.searchParams.get("timeMax")).toBe(
      new Date(NOW + 3 * 24 * 60 * 60_000).toISOString(),
    );
  });

  it("honors lookbehindDays for a history fetch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const calls = stubFetch(() => ({ items: [] }));

    await listUpcomingMeetEvents("tok", OWN_DOMAIN, { lookbehindDays: 90, lookaheadDays: 0 });

    const url = new URL(calls[0].url);
    expect(url.searchParams.get("timeMin")).toBe(
      new Date(NOW - 90 * 24 * 60 * 60_000).toISOString(),
    );
    expect(url.searchParams.get("timeMax")).toBe(new Date(NOW).toISOString());
  });

  it("sends the bearer token in the Authorization header", async () => {
    const calls = stubFetch(() => ({ items: [] }));
    await listUpcomingMeetEvents("tok_xyz", OWN_DOMAIN);
    expect(calls[0].headers.Authorization).toBe("Bearer tok_xyz");
  });

  it("throws on a non-2xx Google response so the caller can classify", async () => {
    stubFetch(() => new Response("429 rate limit", { status: 429 }));
    await expect(listUpcomingMeetEvents("tok", OWN_DOMAIN)).rejects.toThrow(/429/);
  });
});

describe("listUpcomingMeetEvents — shaping", () => {
  it("still skips all-day events and events with no Meet link for confirmed items", async () => {
    stubFetch(() => ({
      items: [
        {
          id: "e_allday",
          status: "confirmed",
          summary: "OOO",
          start: { date: "2026-07-20" },
          end: { date: "2026-07-21" },
        },
        {
          id: "e_nolink",
          status: "confirmed",
          summary: "1:1",
          start: { dateTime: "2026-07-18T09:00:00Z" },
          end: { dateTime: "2026-07-18T09:30:00Z" },
        },
        {
          id: "e_live",
          status: "confirmed",
          summary: "Live",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
          start: { dateTime: "2026-07-18T10:00:00Z" },
          end: { dateTime: "2026-07-18T11:00:00Z" },
        },
      ],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events.map((e) => e.id)).toEqual(["e_live"]);
  });

  it("imports a confirmed Google Calendar event whose Teams link is in its description", async () => {
    const teamsUrl = "https://teams.live.com/meet/1234567890123?p=secret";
    stubFetch(() => ({
      items: [
        {
          id: "e_teams",
          status: "confirmed",
          summary: "Client call",
          description: `Join Microsoft Teams Meeting: ${teamsUrl}`,
          start: { dateTime: "2026-07-18T10:00:00Z" },
          end: { dateTime: "2026-07-18T11:00:00Z" },
        },
      ],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events).toHaveLength(1);
    expect(events[0].meetingUrl).toBe(teamsUrl);
  });

  it("flags hasExternalGuest when any attendee is outside the own domain", async () => {
    stubFetch(() => ({
      items: [
        {
          id: "e_ext",
          status: "confirmed",
          summary: "Client call",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
          start: { dateTime: "2026-07-18T10:00:00Z" },
          end: { dateTime: "2026-07-18T11:00:00Z" },
          attendees: [
            { email: `me@${OWN_DOMAIN}`, self: true, responseStatus: "accepted" },
            { email: "guest@client.io", responseStatus: "needsAction" },
          ],
        },
        {
          id: "e_int",
          status: "confirmed",
          summary: "Team sync",
          hangoutLink: "https://meet.google.com/xyz-defg-hij",
          start: { dateTime: "2026-07-18T12:00:00Z" },
          end: { dateTime: "2026-07-18T12:30:00Z" },
          attendees: [
            { email: `me@${OWN_DOMAIN}`, self: true, responseStatus: "accepted" },
            { email: `peer@${OWN_DOMAIN}`, responseStatus: "accepted" },
          ],
        },
      ],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events.find((e) => e.id === "e_ext")?.hasExternalGuest).toBe(true);
    expect(events.find((e) => e.id === "e_int")?.hasExternalGuest).toBe(false);
  });

  it("maps end from e.end?.dateTime for confirmed events", async () => {
    stubFetch(() => ({
      items: [
        {
          id: "e_live",
          status: "confirmed",
          summary: "Live",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
          start: { dateTime: "2026-07-18T10:00:00Z" },
          end: { dateTime: "2026-07-18T11:00:00Z" },
        },
      ],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events[0].end).toBe("2026-07-18T11:00:00.000Z");
    expect(events[0].status).toBe("confirmed");
  });

  it("normalizes offset-local dateTimes to UTC ISO (Z) at ingestion", async () => {
    // A non-UTC calendar (e.g. Europe/Paris) reports offset-local ISO. Stored
    // values MUST be Z-normalized: the SQL due-sweep windows in lib/db.ts
    // string-compare TEXT started_at against Z-suffixed bounds.
    stubFetch(() => ({
      items: [
        {
          id: "e_paris",
          status: "confirmed",
          summary: "Paris standup",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
          start: { dateTime: "2026-07-18T11:00:00+02:00" },
          end: { dateTime: "2026-07-18T11:30:00+02:00" },
        },
        {
          id: "e_paris_cancelled",
          status: "cancelled",
          start: { dateTime: "2026-07-19T09:00:00+02:00" },
        },
      ],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events[0].start).toBe("2026-07-18T09:00:00.000Z");
    expect(events[0].end).toBe("2026-07-18T09:30:00.000Z");
    // Cancelled stubs get the same treatment when they carry a dateTime.
    expect(events[1].start).toBe("2026-07-19T07:00:00.000Z");
  });

  it("maps organizer from GCalEvent.organizer, marking self", async () => {
    stubFetch(() => ({
      items: [
        {
          id: "e_org",
          status: "confirmed",
          summary: "Standup",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
          start: { dateTime: "2026-07-18T10:00:00Z" },
          end: { dateTime: "2026-07-18T10:30:00Z" },
          organizer: { email: "zoltan@codefox.ai", self: true },
        },
      ],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events[0].organizer).toEqual({ email: "zoltan@codefox.ai", self: true });
  });

  it("omits organizer entirely when Google reports no organizer email", async () => {
    stubFetch(() => ({
      items: [
        {
          id: "e_noorg",
          status: "confirmed",
          summary: "Standup",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
          start: { dateTime: "2026-07-18T10:00:00Z" },
          end: { dateTime: "2026-07-18T10:30:00Z" },
          // organizer present but with no email, and the no-organizer-at-all case
          organizer: { self: false },
        },
        {
          id: "e_noorgfield",
          status: "confirmed",
          summary: "No organizer field",
          hangoutLink: "https://meet.google.com/zzz-yyyy-xxx",
          start: { dateTime: "2026-07-18T11:00:00Z" },
          end: { dateTime: "2026-07-18T11:30:00Z" },
        },
      ],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events[0].organizer).toBeUndefined();
    expect(events[1].organizer).toBeUndefined();
  });

  it("emits a minimal stub for cancelled events instead of skipping them", async () => {
    stubFetch(() => ({
      items: [
        {
          // Google tombstone: no summary, no start.dateTime, no conference data.
          id: "e_cancelled_bare",
          status: "cancelled",
        },
        {
          id: "e_cancelled_partial",
          status: "cancelled",
          summary: "Was: Team sync",
          start: { dateTime: "2026-07-19T09:00:00Z" },
          hangoutLink: "https://meet.google.com/abc-defg-hij",
        },
      ],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events).toEqual([
      {
        id: "e_cancelled_bare",
        status: "cancelled",
        title: "Meeting",
        meetingUrl: "",
        start: "",
        hasExternalGuest: false,
        organizerPrivate: false,
      },
      {
        id: "e_cancelled_partial",
        status: "cancelled",
        title: "Was: Team sync",
        meetingUrl: "https://meet.google.com/abc-defg-hij",
        start: "2026-07-19T09:00:00.000Z",
        hasExternalGuest: false,
        organizerPrivate: false,
      },
    ]);
  });

  it("falls back to the all-day date for a cancelled stub's start when no dateTime", async () => {
    stubFetch(() => ({
      items: [
        {
          id: "e_cancelled_allday",
          status: "cancelled",
          start: { date: "2026-07-20" },
        },
      ],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events[0].start).toBe("2026-07-20");
  });

  it("reports truncated:false when the page is small and there's no nextPageToken", async () => {
    stubFetch(() => ({ items: [{ id: "e1", status: "cancelled" }] }));

    const { truncated } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(truncated).toBe(false);
  });

  it("follows nextPageToken and returns every page's events", async () => {
    let page = 0;
    const calls = stubFetch(() => {
      page++;
      return page < 3
        ? { items: [{ id: `e_${page}`, status: "cancelled" }], nextPageToken: `tok_${page}` }
        : { items: [{ id: "e_3", status: "cancelled" }] };
    });

    const { events, truncated } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events.map((e) => e.id)).toEqual(["e_1", "e_2", "e_3"]);
    expect(truncated).toBe(false);
    // Page 2 onward carries the previous page's token.
    expect(new URL(calls[1].url).searchParams.get("pageToken")).toBe("tok_1");
    expect(new URL(calls[0].url).searchParams.get("pageToken")).toBeNull();
  });

  it("stops after MAX_PAGES and reports truncated when events remain", async () => {
    const calls = stubFetch(() => ({
      items: [{ id: "e", status: "cancelled" }],
      nextPageToken: "always_more",
    }));

    const { truncated } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    // Bounded: a calendar that never runs out can't hold a sync tick open.
    expect(calls).toHaveLength(4);
    expect(truncated).toBe(true);
  });

  it("derives organizerPrivate from Google's per-event visibility flag", async () => {
    const cases: [string, string | undefined][] = [
      ["e_private", "private"],
      ["e_confidential", "confidential"],
      ["e_default", "default"],
      ["e_public", "public"],
      ["e_missing", undefined],
      ["e_unknown", "someFutureValue"],
      ["e_uppercase", "PRIVATE"],
    ];
    stubFetch(() => ({
      items: cases.map(([id, visibility], i) => ({
        id,
        status: "confirmed",
        summary: id,
        visibility,
        hangoutLink: "https://meet.google.com/abc-defg-hij",
        start: { dateTime: `2026-07-18T${String(10 + i).padStart(2, "0")}:00:00Z` },
        end: { dateTime: `2026-07-18T${String(10 + i).padStart(2, "0")}:30:00Z` },
      })),
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events.map((e) => [e.id, e.organizerPrivate])).toEqual([
      ["e_private", true],
      ["e_confidential", true],
      ["e_default", false],
      ["e_public", false],
      ["e_missing", false],
      // A value Google adds later must never read as more private than it is.
      ["e_unknown", false],
      ["e_uppercase", true],
    ]);
  });

  it("derives organizerPrivate on cancelled stubs too, so the field is never undefined", async () => {
    stubFetch(() => ({
      items: [{ id: "e_gone", status: "cancelled", visibility: "private" }],
    }));

    const { events } = await listUpcomingMeetEvents("tok", OWN_DOMAIN);

    expect(events[0].organizerPrivate).toBe(true);
  });
});
