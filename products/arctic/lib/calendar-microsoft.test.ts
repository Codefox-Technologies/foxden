import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// `lib/calendar-microsoft.ts` starts with `import "server-only"` because it
// holds the Entra client secret. Stub that guard so vitest can import the
// module — same pattern as the Google twin, `lib/calendar-events.test.ts`,
// whose structure this file mirrors deliberately: the two providers feed the
// same DTO, so their contract tests should be readable side by side.
vi.mock("server-only", () => ({}));

process.env.AUTH_MICROSOFT_ID ??= "ms-client-id";
process.env.AUTH_MICROSOFT_SECRET ??= "ms-client-secret";

const {
  exchangeMicrosoftCode,
  graphUtcIso,
  listAllUpcomingEventsMicrosoft,
  listUpcomingMeetEventsMicrosoft,
} = await import("./calendar-microsoft");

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
/** The connected account. Graph flags no row as "self", so identity is email. */
const SELF = `me@${OWN_DOMAIN}`;
const NOW = new Date("2026-07-17T12:00:00.000Z").getTime();

/**
 * The exact `$select` the module sends. Asserted literally: a field silently
 * dropped from it is a field that reads `undefined` in every mapped event, and
 * nothing else in the suite would notice.
 */
const SELECT =
  "id,iCalUId,subject,start,end,isAllDay,isCancelled,webLink,body,bodyPreview,location,onlineMeeting,onlineMeetingUrl,organizer,attendees,sensitivity,responseStatus";

const TEAMS_JOIN =
  "https://teams.microsoft.com/l/meetup-join/19%3ameeting_join%40thread.v2/0?context=%7B%22Tid%22%3A%22tenant%22%7D";

/**
 * Wrap fixture events in a Graph page — and enforce the module's id invariant
 * on the way in. `lib/sync-plan.ts` splits `Meeting.calendarEventId`
 * (`${id}:${startISO}`) on the FIRST colon, so an id containing one truncates
 * and breaks dedupe. Real Graph ids are base64url-ish and carry none; checking
 * it here rather than trusting it means every fixture in this file models that,
 * including the ones written later.
 */
function graphPage(value: Record<string, unknown>[], nextLink?: string): object {
  for (const e of value) expect(String(e.id)).not.toContain(":");
  return nextLink ? { value, "@odata.nextLink": nextLink } : { value };
}

describe("graphUtcIso", () => {
  // This block runs in a NON-UTC zone on purpose, and that is the only reason
  // the equality assertions below mean anything.
  //
  // In a UTC process `Date.parse` of a zone-less "2026-09-09T11:00:00.0000000"
  // lands on the same instant as the Z-suffixed form, so every assertion here
  // passes just as happily with the `Z` append deleted — which was measured, not
  // assumed: the review mutated the append away and all 40 tests stayed green
  // under TZ=UTC, i.e. under CI. Pinning the zone for this one describe block
  // makes the append load-bearing everywhere the suite runs.
  //
  // Scoped to this file rather than set suite-wide in `vitest.config.ts`, which
  // would change the environment of every existing date test in Arctic.
  const REAL_TZ = process.env.TZ;
  beforeAll(() => {
    // Chosen for a large, DST-varying offset: a sign error or a dropped
    // designator moves the instant by 7 or 8 hours, never by zero.
    process.env.TZ = "America/Los_Angeles";
  });
  afterAll(() => {
    if (REAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = REAL_TZ;
  });

  it("stamps a zone-less Graph dateTime as UTC", () => {
    // The shape Graph actually returns: seven fractional digits, no designator.
    expect(graphUtcIso({ dateTime: "2026-09-09T11:00:00.0000000", timeZone: "UTC" })).toBe(
      "2026-09-09T11:00:00.000Z",
    );
  });

  it("reads a missing timeZone as UTC — the Prefer header's promise", () => {
    expect(graphUtcIso({ dateTime: "2026-09-09T11:00:00.0000000" })).toBe(
      "2026-09-09T11:00:00.000Z",
    );
  });

  it("accepts the zone name case-insensitively and with padding", () => {
    expect(graphUtcIso({ dateTime: "2026-09-09T11:00:00.0000000", timeZone: "utc" })).toBe(
      "2026-09-09T11:00:00.000Z",
    );
    expect(graphUtcIso({ dateTime: "2026-09-09T11:00:00.0000000", timeZone: " UTC " })).toBe(
      "2026-09-09T11:00:00.000Z",
    );
  });

  it("normalizes a value that already carries Z instead of suffixing it twice", () => {
    expect(graphUtcIso({ dateTime: "2026-09-09T11:00:00Z", timeZone: "UTC" })).toBe(
      "2026-09-09T11:00:00.000Z",
    );
  });

  it("normalizes a value that already carries a ±hh:mm offset", () => {
    // A double-suffixed "…+02:00Z" is unparsable and `toUtcIso` would hand back
    // the raw string, which then fails every Z-suffixed SQL window compare.
    expect(graphUtcIso({ dateTime: "2026-09-09T13:00:00+02:00" })).toBe(
      "2026-09-09T11:00:00.000Z",
    );
    expect(graphUtcIso({ dateTime: "2026-09-09T13:00:00+0200" })).toBe(
      "2026-09-09T11:00:00.000Z",
    );
  });

  it("throws, naming the zone, when Graph did not honour the UTC Prefer header", () => {
    const call = () =>
      graphUtcIso({
        dateTime: "2026-09-09T11:00:00.0000000",
        timeZone: "Pacific Standard Time",
      });
    // The zone must be IN the message: the operator's first question is which
    // zone Graph substituted, and a loud throw beats a silently hours-off
    // `started_at` that has the bot dial into an empty room.
    expect(call).toThrow(/Pacific Standard Time/);
    expect(call).toThrow(/non-UTC/);
  });

  it("throws for an IANA zone too, not just the Windows names", () => {
    expect(() =>
      graphUtcIso({ dateTime: "2026-09-09T11:00:00.0000000", timeZone: "Europe/Paris" }),
    ).toThrow(/Europe\/Paris/);
  });
});

describe("listUpcomingMeetEventsMicrosoft — request", () => {
  it("spans a 7-day window by default: startDateTime = now-60s, endDateTime = now+7d", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const calls = stubFetch(() => graphPage([]));

    await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe("https://graph.microsoft.com/v1.0/me/calendarView");
    expect(url.searchParams.get("$orderby")).toBe("start/dateTime");
    expect(url.searchParams.get("$top")).toBe("250");
    expect(url.searchParams.get("$select")).toBe(SELECT);
    expect(url.searchParams.get("startDateTime")).toBe(new Date(NOW - 60_000).toISOString());
    expect(url.searchParams.get("endDateTime")).toBe(
      new Date(NOW + 7 * 24 * 60 * 60_000).toISOString(),
    );
  });

  it("honors an overridden lookaheadDays", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const calls = stubFetch(() => graphPage([]));

    await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF, { lookaheadDays: 3 });

    expect(new URL(calls[0].url).searchParams.get("endDateTime")).toBe(
      new Date(NOW + 3 * 24 * 60 * 60_000).toISOString(),
    );
  });

  it("honors lookbehindDays for a history fetch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const calls = stubFetch(() => graphPage([]));

    await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF, {
      lookbehindDays: 90,
      lookaheadDays: 0,
    });

    const url = new URL(calls[0].url);
    expect(url.searchParams.get("startDateTime")).toBe(
      new Date(NOW - 90 * 24 * 60 * 60_000).toISOString(),
    );
    expect(url.searchParams.get("endDateTime")).toBe(new Date(NOW).toISOString());
  });

  it("sends the bearer token and the UTC Prefer header", async () => {
    const calls = stubFetch(() => graphPage([]));
    await listUpcomingMeetEventsMicrosoft("tok_xyz", OWN_DOMAIN, SELF);
    expect(calls[0].headers.Authorization).toBe("Bearer tok_xyz");
    expect(calls[0].headers.Prefer).toBe('outlook.timezone="UTC"');
  });

  it("throws on a non-2xx Graph response so the caller can classify", async () => {
    stubFetch(() => new Response("429 too many requests", { status: 429 }));
    await expect(listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF)).rejects.toThrow(/429/);
  });
});

describe("listUpcomingMeetEventsMicrosoft — shaping", () => {
  it("skips all-day events on the flag, and events with no join link", async () => {
    stubFetch(() =>
      graphPage([
        {
          // Gated on isAllDay, not on a missing dateTime: Graph always sends
          // one (midnight), so the Google-shaped check would let this through.
          id: "e_allday",
          subject: "OOO",
          isAllDay: true,
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: { dateTime: "2026-07-20T00:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-21T00:00:00.0000000", timeZone: "UTC" },
        },
        {
          id: "e_nolink",
          subject: "1:1",
          start: { dateTime: "2026-07-18T09:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T09:30:00.0000000", timeZone: "UTC" },
        },
        {
          id: "e_live",
          subject: "Live",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events.map((e) => e.id)).toEqual(["e_live"]);
  });

  it("prefers onlineMeeting.joinUrl over onlineMeetingUrl and over a textual link", async () => {
    stubFetch(() =>
      graphPage([
        {
          id: "e_joinurl",
          subject: "A",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          onlineMeetingUrl: "https://teams.live.com/meet/1234567890123?p=ignored",
          location: { displayName: "https://meet.google.com/abc-defg-hij" },
          start: { dateTime: "2026-07-18T09:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
        },
        {
          // Older / forwarded rows carry only the flat field.
          id: "e_flat",
          subject: "B",
          onlineMeetingUrl: "https://teams.live.com/meet/1234567890123?p=flat",
          location: { displayName: "https://meet.google.com/abc-defg-hij" },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events.map((e) => e.meetingUrl)).toEqual([
      TEAMS_JOIN,
      "https://teams.live.com/meet/1234567890123?p=flat",
    ]);
  });

  it("finds links in location before body and preserves the join query", async () => {
    const locationUrl =
      "https://teams.microsoft.com/l/meetup-join/19%3ameeting_location%40thread.v2/0?context=%7B%22Tid%22%3A%22tenant%22%7D";
    const bodyUrl = "https://teams.live.com/meet/1234567890123?p=body-pass";
    stubFetch(() =>
      graphPage([
        {
          id: "e_teams_location",
          subject: "Teams call",
          location: { displayName: `Microsoft Teams meeting: ${locationUrl}` },
          body: { contentType: "html", content: `Fallback link: ${bodyUrl}` },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events[0].meetingUrl).toBe(locationUrl);
  });

  it("extracts an HTML-escaped Teams link from the body", async () => {
    stubFetch(() =>
      graphPage([
        {
          id: "e_teams_body",
          subject: "Teams call",
          body: {
            contentType: "html",
            content:
              '<a href="https://teams.live.com/meet/1234567890123?p=secret&amp;foo=bar">Join</a>',
          },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events[0].meetingUrl).toBe("https://teams.live.com/meet/1234567890123?p=secret&foo=bar");
  });

  it("rejects a Teams hostname mentioned in another site's path, and a lookalike host", async () => {
    stubFetch(() =>
      graphPage([
        {
          id: "e_spoof_path",
          subject: "Not Teams",
          body: {
            contentType: "text",
            content: "https://example.com/teams.microsoft.com/meet/1234567890123?p=secret",
          },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
        },
        {
          id: "e_spoof_host",
          subject: "Not Teams",
          body: {
            contentType: "text",
            content: "https://teams.microsoft.com.evil.example/meet/1234567890123?p=secret",
          },
          start: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T12:00:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    // Neither yields a link, so neither survives the meet-only filter.
    expect(events).toEqual([]);
  });

  it("flags hasExternalGuest when any attendee is outside the own domain", async () => {
    stubFetch(() =>
      graphPage([
        {
          id: "e_ext",
          subject: "Client call",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
          attendees: [
            { emailAddress: { address: SELF }, status: { response: "accepted" } },
            { emailAddress: { address: "guest@client.io" }, status: { response: "none" } },
          ],
        },
        {
          id: "e_int",
          subject: "Team sync",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: { dateTime: "2026-07-18T12:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T12:30:00.0000000", timeZone: "UTC" },
          attendees: [
            { emailAddress: { address: SELF }, status: { response: "accepted" } },
            { emailAddress: { address: `peer@${OWN_DOMAIN}` }, status: { response: "accepted" } },
          ],
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events.find((e) => e.id === "e_ext")?.hasExternalGuest).toBe(true);
    expect(events.find((e) => e.id === "e_int")?.hasExternalGuest).toBe(false);
  });

  it("maps end and status for confirmed events", async () => {
    stubFetch(() =>
      graphPage([
        {
          id: "e_live",
          subject: "Live",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events[0].start).toBe("2026-07-18T10:00:00.000Z");
    expect(events[0].end).toBe("2026-07-18T11:00:00.000Z");
    expect(events[0].status).toBe("confirmed");
  });

  it("maps the organizer, marking self by email, and omits it when there is no address", async () => {
    stubFetch(() =>
      graphPage([
        {
          id: "e_org_self",
          subject: "Standup",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          organizer: { emailAddress: { name: "Me", address: SELF.toUpperCase() } },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T10:30:00.0000000", timeZone: "UTC" },
        },
        {
          id: "e_org_other",
          subject: "Client call",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          organizer: { emailAddress: { name: "Them", address: "them@client.io" } },
          start: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:30:00.0000000", timeZone: "UTC" },
        },
        {
          // organizer present but with no address, and the no-organizer case.
          id: "e_noorg",
          subject: "No address",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          organizer: { emailAddress: { name: "Anonymous" } },
          start: { dateTime: "2026-07-18T12:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T12:30:00.0000000", timeZone: "UTC" },
        },
        {
          id: "e_noorgfield",
          subject: "No organizer field",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: { dateTime: "2026-07-18T13:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T13:30:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events[0].organizer).toEqual({ email: SELF.toUpperCase(), self: true });
    expect(events[1].organizer).toEqual({ email: "them@client.io", self: false });
    expect(events[2].organizer).toBeUndefined();
    expect(events[3].organizer).toBeUndefined();
  });

  it("folds Graph's attendee response vocabulary onto the DTO's four values", async () => {
    // No event-level responseStatus and no attendee matching SELF, so every row
    // below is the collection's own value, unmodified.
    const cases: [string, string | undefined][] = [
      ["accepted", "accepted"],
      ["declined", "declined"],
      ["tentative", "tentativelyAccepted"],
      ["organizer", "organizer"],
      ["none", "none"],
      ["notresponded", "notResponded"],
      ["unknown", "someFutureValue"],
      ["missing", undefined],
    ];
    stubFetch(() =>
      graphPage([
        {
          id: "e_responses",
          subject: "Wide invite",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
          attendees: cases.map(([slug, response]) => ({
            emailAddress: { address: `${slug}@client.io` },
            status: response === undefined ? {} : { response },
          })),
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events[0].attendees?.map((a) => [a.email, a.responseStatus])).toEqual([
      ["accepted@client.io", "accepted"],
      ["declined@client.io", "declined"],
      ["tentative@client.io", "tentative"],
      // Google marks the organizer's own row accepted; the auto-join rules
      // already read it that way.
      ["organizer@client.io", "accepted"],
      ["none@client.io", "needsAction"],
      ["notresponded@client.io", "needsAction"],
      ["unknown@client.io", "needsAction"],
      ["missing@client.io", "needsAction"],
    ]);
  });

  it("takes the self row's status from the event-level responseStatus", async () => {
    // The attendee collection reports what the ORGANIZER's copy knows, which
    // lags; `responseStatus` is the signed-in user's authoritative RSVP.
    stubFetch(() =>
      graphPage([
        {
          id: "e_rsvp",
          subject: "Client call",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          responseStatus: { response: "declined" },
          start: { dateTime: "2026-07-18T10:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T11:00:00.0000000", timeZone: "UTC" },
          attendees: [
            { emailAddress: { address: SELF }, status: { response: "none" } },
            { emailAddress: { address: "guest@client.io" }, status: { response: "accepted" } },
          ],
        },
        {
          // No event-level RSVP: the self row keeps the collection's value.
          id: "e_norsvp",
          subject: "Team sync",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: { dateTime: "2026-07-18T12:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-07-18T12:30:00.0000000", timeZone: "UTC" },
          attendees: [{ emailAddress: { address: SELF }, status: { response: "accepted" } }],
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events[0].attendees).toEqual([
      {
        email: SELF,
        displayName: undefined,
        responseStatus: "declined",
        self: true,
        isOrgMember: true,
      },
      {
        email: "guest@client.io",
        displayName: undefined,
        responseStatus: "accepted",
        self: false,
        isOrgMember: false,
      },
    ]);
    expect(events[1].attendees?.[0].responseStatus).toBe("accepted");
  });

  it("derives organizerPrivate from Graph's sensitivity, failing safe on an unknown value", async () => {
    const cases: [string, string | undefined][] = [
      ["e_normal", "normal"],
      ["e_personal", "personal"],
      ["e_private", "private"],
      ["e_confidential", "confidential"],
      ["e_missing", undefined],
      ["e_unknown", "someFutureValue"],
      ["e_uppercase", "PRIVATE"],
    ];
    stubFetch(() =>
      graphPage(
        cases.map(([id, sensitivity], i) => ({
          id,
          subject: id,
          sensitivity,
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: {
            dateTime: `2026-07-18T${String(10 + i).padStart(2, "0")}:00:00.0000000`,
            timeZone: "UTC",
          },
          end: {
            dateTime: `2026-07-18T${String(10 + i).padStart(2, "0")}:30:00.0000000`,
            timeZone: "UTC",
          },
        })),
      ),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events.map((e) => [e.id, e.organizerPrivate])).toEqual([
      ["e_normal", false],
      // `personal` reads as private — the REVERSE of the Google module's rule.
      // `organizerPrivate` feeds decideAutoShare, where true means "keep it
      // private", so an unfamiliar value must fail toward MORE private.
      ["e_personal", true],
      ["e_private", true],
      ["e_confidential", true],
      ["e_missing", false],
      ["e_unknown", true],
      ["e_uppercase", true],
    ]);
  });
});

describe("listUpcomingMeetEventsMicrosoft — paging", () => {
  it("reports truncated:false when the page is short and carries no nextLink", async () => {
    stubFetch(() => graphPage([{ id: "e1", isCancelled: true }]));

    const { truncated } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(truncated).toBe(false);
  });

  it("follows @odata.nextLink verbatim, resending the Prefer header on every page", async () => {
    const nextLink =
      "https://graph.microsoft.com/v1.0/me/calendarView?$skiptoken=OTk5&$select=id";
    let page = 0;
    const calls = stubFetch(() => {
      page++;
      return page === 1
        ? graphPage([{ id: "e_1", isCancelled: true }], nextLink)
        : graphPage([{ id: "e_2", isCancelled: true }]);
    });

    const { events, truncated } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events.map((e) => e.id)).toEqual(["e_1", "e_2"]);
    expect(truncated).toBe(false);
    // Absolute URL, already carrying the window and $select — followed as-is.
    expect(calls[1].url).toBe(nextLink);
    // A page fetched without the header comes back in the mailbox's own zone,
    // which `graphUtcIso` would then throw on.
    expect(calls[1].headers.Prefer).toBe('outlook.timezone="UTC"');
    expect(calls[1].headers.Authorization).toBe("Bearer tok");
  });

  it("stops after MAX_PAGES and reports truncated when events remain", async () => {
    const calls = stubFetch(() =>
      graphPage(
        [{ id: "e", isCancelled: true }],
        "https://graph.microsoft.com/v1.0/me/calendarView?$skiptoken=always_more",
      ),
    );

    const { truncated } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    // Bounded: a calendar that never runs out can't hold a sync tick open. And
    // `truncated` must stay honest — the planner suppresses disappearance-based
    // cancellation for a truncated tick, which is the ONLY thing covering a
    // hard-deleted Graph event.
    expect(calls).toHaveLength(4);
    expect(truncated).toBe(true);
  });
});

describe("listUpcomingMeetEventsMicrosoft — cancellation", () => {
  it("emits a minimal stub for isCancelled events instead of skipping them", async () => {
    stubFetch(() =>
      graphPage([
        {
          // An organizer-cancelled meeting stays on the attendee's calendar
          // with the flag set — Graph has no tombstones and no showDeleted.
          id: "e_cancelled_bare",
          isCancelled: true,
        },
        {
          id: "e_cancelled_partial",
          isCancelled: true,
          subject: "Was: Team sync",
          sensitivity: "private",
          onlineMeeting: { joinUrl: TEAMS_JOIN },
          start: { dateTime: "2026-07-19T09:00:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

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
        meetingUrl: TEAMS_JOIN,
        start: "2026-07-19T09:00:00.000Z",
        hasExternalGuest: false,
        // Derived on stubs too, so the field is never undefined.
        organizerPrivate: true,
      },
    ]);
  });

  it("falls back to the all-day date for a cancelled stub's start", async () => {
    stubFetch(() =>
      graphPage([
        {
          id: "e_cancelled_allday",
          isCancelled: true,
          isAllDay: true,
          start: { dateTime: "2026-07-20T00:00:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const { events } = await listUpcomingMeetEventsMicrosoft("tok", OWN_DOMAIN, SELF);

    expect(events[0].start).toBe("2026-07-20");
  });
});

describe("exchangeMicrosoftCode — which address gets stored", () => {
  // This resolution order is the whole fix for a permanent over-sharing bug: the
  // stored address is matched against `attendees[].emailAddress.address` to
  // decide who "self" is, and Graph's `mail` is the address that actually appears
  // there. A UPN, or the Arctic sign-in email, matches nothing — and an
  // unmatched owner is counted as his own org peer.
  const TOKENS = { access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "Calendars.Read" };

  /** `{"upn":"upn@codefox.ai"}` as an unsigned JWT payload segment. */
  const ID_TOKEN = `x.${Buffer.from(JSON.stringify({ upn: "upn@codefox.ai" })).toString("base64url")}.y`;

  function stub(meStatus: number, meBody: unknown, idToken?: string) {
    return vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("/me")
        ? { status: meStatus, payload: meBody }
        : { status: 200, payload: idToken ? { ...TOKENS, id_token: idToken } : TOKENS };
      return new Response(JSON.stringify(body.payload), {
        status: body.status,
        headers: { "Content-Type": "application/json" },
      });
    });
  }

  it("prefers Graph mail over userPrincipalName", async () => {
    vi.stubGlobal("fetch", stub(200, { mail: "mail@codefox.ai", userPrincipalName: "upn@codefox.ai" }));
    expect((await exchangeMicrosoftCode("code")).email).toBe("mail@codefox.ai");
  });

  it("falls to userPrincipalName when the mailbox has no mail attribute", async () => {
    vi.stubGlobal("fetch", stub(200, { mail: null, userPrincipalName: "upn@codefox.ai" }));
    expect((await exchangeMicrosoftCode("code")).email).toBe("upn@codefox.ai");
  });

  it("falls back to the id_token claims when /me answers non-OK", async () => {
    // Regression guard. A 403 (User.Read withheld by conditional access), a 429
    // during bulk onboarding, or a 5xx must NOT skip the claims: returning null
    // here sends the callback to its `ctx.email` fallback and stores the Arctic
    // sign-in address, which matches no attendee row at all — strictly worse
    // than the UPN this ordering exists to avoid.
    vi.stubGlobal("fetch", stub(403, { error: "forbidden" }, ID_TOKEN));
    expect((await exchangeMicrosoftCode("code")).email).toBe("upn@codefox.ai");
  });

  it("falls back to the id_token claims when the Graph call throws", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/me")) throw new Error("network");
        return new Response(JSON.stringify({ ...TOKENS, id_token: ID_TOKEN }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    expect((await exchangeMicrosoftCode("code")).email).toBe("upn@codefox.ai");
  });

  it("returns a null email rather than failing an otherwise-successful exchange", async () => {
    vi.stubGlobal("fetch", stub(500, {}));
    const tok = await exchangeMicrosoftCode("code");
    expect(tok.email).toBeNull();
    expect(tok.refreshToken).toBe("rt");
  });
});
