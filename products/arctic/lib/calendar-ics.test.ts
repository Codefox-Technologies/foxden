import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// Names the tests resolve; the shared guard looks hosts up through node:dns/promises.
const dns = vi.hoisted(() => ({ answers: {} as Record<string, string[]> }));
vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) => {
    const found = dns.answers[host];
    if (!found) throw new Error("ENOTFOUND");
    return found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  },
}));

const {
  IcsFetchError,
  clearIcsCache,
  fetchIcs,
  listAllUpcomingEventsIcs,
  listUpcomingMeetEventsIcs,
  normalizeIcsUrl,
  occurrencesIn,
} = await import("./calendar-ics");

// IP literals skip DNS, so the SSRF guard is exercised without a resolver.
const FEED_URL = "https://93.184.216.34/basic.ics";

const FEED = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//test//EN",
  "BEGIN:VTIMEZONE",
  "TZID:Europe/London",
  "BEGIN:STANDARD",
  "DTSTART:19701025T020000",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "BEGIN:DAYLIGHT",
  "DTSTART:19700329T010000",
  "TZOFFSETFROM:+0000",
  "TZOFFSETTO:+0100",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "END:VTIMEZONE",
  // Weekly standup, Mondays 10:00 London; skipped, moved to 14:00.
  "BEGIN:VEVENT",
  "UID:standup@test",
  "DTSTART;TZID=Europe/London:20261005T100000",
  "DTEND;TZID=Europe/London:20261005T103000",
  "RRULE:FREQ=WEEKLY;COUNT=6",
  "EXDATE;TZID=Europe/London:20261012T100000",
  "SUMMARY:Standup",
  "X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij",
  "ORGANIZER;CN=Owner:mailto:owner@acme.test",
  "ATTENDEE;CN=Owner;PARTSTAT=ACCEPTED:mailto:owner@acme.test",
  "ATTENDEE;PARTSTAT=TENTATIVE:mailto:guest@other.test",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:standup@test",
  "RECURRENCE-ID;TZID=Europe/London:20261019T100000",
  "DTSTART;TZID=Europe/London:20261019T140000",
  "DTEND;TZID=Europe/London:20261019T143000",
  "SUMMARY:Standup (moved)",
  "X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij",
  "END:VEVENT",
  // Zoom link only in LOCATION, private.
  "BEGIN:VEVENT",
  "UID:zoom@test",
  "DTSTART:20261007T150000Z",
  "DTEND:20261007T160000Z",
  "SUMMARY:Customer call",
  "LOCATION:https://us02web.zoom.us/j/123456789",
  "CLASS:PRIVATE",
  "END:VEVENT",
  // Teams link only in DESCRIPTION.
  "BEGIN:VEVENT",
  "UID:teams@test",
  "DTSTART:20261008T090000Z",
  "DTEND:20261008T093000Z",
  "SUMMARY:Partner sync",
  "DESCRIPTION:Join: https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:cancelled@test",
  "DTSTART:20261008T110000Z",
  "DTEND:20261008T113000Z",
  "STATUS:CANCELLED",
  "SUMMARY:Cancelled",
  "URL:https://meet.google.com/xyz-abcd-efg",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:allday@test",
  "DTSTART;VALUE=DATE:20261009",
  "DTEND;VALUE=DATE:20261010",
  "SUMMARY:Offsite",
  "URL:https://meet.google.com/day-long-one",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:nolink@test",
  "DTSTART:20261009T120000Z",
  "DTEND:20261009T130000Z",
  "SUMMARY:Lunch",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

const at = (iso: string) => Date.parse(iso);

function respond(body: string, init: { status?: number; headers?: Record<string, string> } = {}) {
  return { status: 200, headers: {}, ...init, body: Buffer.from(body) };
}

beforeEach(() => {
  clearIcsCache();
  vi.useRealTimers();
});

describe("occurrencesIn", () => {
  const all = occurrencesIn(FEED, at("2026-10-01T00:00:00Z"), at("2026-11-30T00:00:00Z"));
  const standups = all.filter((o) => o.uid === "standup@test");

  it("expands the recurrence, drops the EXDATE and applies the override", () => {
    expect(standups.map((o) => o.start)).toEqual([
      "2026-10-05T09:00:00.000Z", // BST: 10:00 London is 09:00Z
      "2026-10-19T13:00:00.000Z", // moved to 14:00 London
      "2026-10-26T10:00:00.000Z", // GMT
      "2026-11-02T10:00:00.000Z",
      "2026-11-09T10:00:00.000Z",
    ]);
    expect(standups[1].title).toBe("Standup (moved)");
  });

  it("gives every occurrence a distinct id with no colon", () => {
    const ids = all.map((o) => o.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("keeps an id stable across reads", () => {
    const again = occurrencesIn(FEED, at("2026-10-01T00:00:00Z"), at("2026-11-30T00:00:00Z"));
    expect(again.map((o) => o.id)).toEqual(all.map((o) => o.id));
  });

  it("finds the link in the conference field, location or description", () => {
    const byUid = (uid: string) => all.find((o) => o.uid === uid)!;
    expect(byUid("standup@test").meetingUrl).toContain("meet.google.com/abc-defg-hij");
    expect(byUid("zoom@test").meetingUrl).toContain("zoom.us/j/123456789");
    expect(byUid("teams@test").meetingUrl).toContain("teams.microsoft.com/l/meetup-join");
    expect(byUid("nolink@test").meetingUrl).toBeNull();
  });

  it("skips cancelled events and keeps an all-day date as written", () => {
    expect(all.some((o) => o.uid === "cancelled@test")).toBe(false);
    const day = all.find((o) => o.uid === "allday@test")!;
    expect(day).toMatchObject({ isAllDay: true, start: "2026-10-09", end: "2026-10-10" });
  });

  it("reads response status and the private flag", () => {
    expect(standups[0].attendees).toEqual([
      { email: "owner@acme.test", displayName: "Owner", responseStatus: "accepted" },
      { email: "guest@other.test", displayName: undefined, responseStatus: "tentative" },
    ]);
    expect(all.find((o) => o.uid === "zoom@test")!.privateEvent).toBe(true);
  });

  it("returns only what overlaps the window", () => {
    const week = occurrencesIn(FEED, at("2026-10-06T00:00:00Z"), at("2026-10-08T00:00:00Z"));
    expect(week.map((o) => o.uid)).toEqual(["zoom@test"]);
  });
});

describe("listUpcomingMeetEventsIcs", () => {
  it("returns timed, linked events with attendees and never truncates", async () => {
    vi.useFakeTimers({ now: at("2026-10-04T00:00:00Z"), toFake: ["Date"] });
    const fetcher = vi.fn(async () => respond(FEED));
    const result = await listUpcomingMeetEventsIcs(FEED_URL, "acme.test", "owner@acme.test", { lookaheadDays: 7 }, fetcher);
    expect(result.truncated).toBe(false);
    // The all-day offsite, the link-free lunch and the cancelled event are left out.
    expect(result.events.map((e) => e.title)).toEqual(["Standup", "Customer call", "Partner sync"]);
    const standup = result.events[0];
    expect(standup.organizer).toEqual({ email: "owner@acme.test", self: true });
    expect(standup.hasExternalGuest).toBe(true);
    expect(standup.attendees?.find((a) => a.self)?.email).toBe("owner@acme.test");
    expect(result.events[1].organizerPrivate).toBe(true);
  });

  it("downloads once for the lookahead and lookbehind reads of one tick", async () => {
    vi.useFakeTimers({ now: at("2026-10-07T00:00:00Z"), toFake: ["Date"] });
    const fetcher = vi.fn(async () => respond(FEED));
    await listUpcomingMeetEventsIcs(FEED_URL, "acme.test", "owner@acme.test", {}, fetcher);
    await listUpcomingMeetEventsIcs(FEED_URL, "acme.test", "owner@acme.test", { lookbehindDays: 1 }, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("throws on a failed download rather than reporting an empty calendar", async () => {
    const fetcher = vi.fn(async () => respond("nope", { status: 404 }));
    await expect(
      listUpcomingMeetEventsIcs(FEED_URL, "acme.test", "owner@acme.test", {}, fetcher),
    ).rejects.toBeInstanceOf(IcsFetchError);
  });
});

describe("normalizeIcsUrl", () => {
  it("turns webcal into https", () => {
    expect(normalizeIcsUrl(" webcal://calendar.example/feed.ics ")).toBe("https://calendar.example/feed.ics");
  });

  it("refuses http, credentials and non-links", () => {
    expect(() => normalizeIcsUrl("http://calendar.example/feed.ics")).toThrow(IcsFetchError);
    expect(() => normalizeIcsUrl("https://user:pass@calendar.example/feed.ics")).toThrow(IcsFetchError);
    expect(() => normalizeIcsUrl("not a link")).toThrow(IcsFetchError);
  });
});

describe("fetchIcs", () => {
  it.each(["https://127.0.0.1/a.ics", "https://10.1.2.3/a.ics", "https://169.254.169.254/a.ics", "https://[::1]/a.ics", "https://[::ffff:127.0.0.1]/a.ics", "https://[::ffff:a01:203]/a.ics", "https://198.18.0.1/a.ics"])(
    "refuses a private address (%s) without fetching it",
    async (url) => {
      const fetcher = vi.fn();
      await expect(fetchIcs(url, fetcher)).rejects.toThrow("public server");
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("re-checks every redirect hop", async () => {
    const fetcher = vi.fn(async () => respond("", { status: 302, headers: { location: "https://192.168.1.10/a.ics" } }));
    await expect(fetchIcs(FEED_URL, fetcher)).rejects.toThrow("public server");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("follows a public redirect", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(respond("", { status: 301, headers: { location: "https://93.184.216.35/b.ics" } }))
      .mockResolvedValueOnce(respond(FEED));
    expect(await fetchIcs(FEED_URL, fetcher)).toContain("BEGIN:VCALENDAR");
    expect(String(fetcher.mock.calls[1]![0])).toBe("https://93.184.216.35/b.ics");
    expect(fetcher.mock.calls[1]![1]).toBe("93.184.216.35");
  });

  it("connects to the address it vetted, not to a second lookup of the name", async () => {
    dns.answers["cal.example.test"] = ["93.184.216.34"];
    const fetcher = vi.fn(async (_url: URL, _address: string) => respond(FEED));
    await fetchIcs("https://cal.example.test/a.ics", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![1]).toBe("93.184.216.34");
  });

  it("refuses a name that resolves to a private address, and one that does not resolve", async () => {
    dns.answers["rebind.example.test"] = ["93.184.216.34", "10.0.0.5"];
    const fetcher = vi.fn();
    await expect(fetchIcs("https://rebind.example.test/a.ics", fetcher)).rejects.toThrow("public server");
    await expect(fetchIcs("https://nowhere.example.test/a.ics", fetcher)).rejects.toThrow("could not be found");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("gives up after too many redirects", async () => {
    const fetcher = vi.fn(async () => respond("", { status: 302, headers: { location: FEED_URL } }));
    await expect(fetchIcs(FEED_URL, fetcher)).rejects.toThrow("too many times");
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("refuses a body over 5 MB", async () => {
    const big = "A".repeat(5 * 1024 * 1024 + 1);
    const fetcher = vi.fn(async () => respond(big));
    await expect(fetchIcs(FEED_URL, fetcher)).rejects.toThrow("5 MB");
  });

  it("refuses a page that is not a calendar", async () => {
    const fetcher = vi.fn(async () => respond("<html>sign in</html>"));
    await expect(fetchIcs(FEED_URL, fetcher)).rejects.toThrow("did not return a calendar");
  });

  it("never puts the address in an error", async () => {
    const secret = "https://93.184.216.34/private-abc123secret/basic.ics";
    const fetcher = vi.fn(async () => {
      throw new Error(`connect failed ${secret}`);
    });
    const err = await fetchIcs(secret, fetcher).catch((e: Error) => e);
    expect(err).toBeInstanceOf(IcsFetchError);
    expect((err as Error).message).not.toContain("abc123secret");
  });
});
