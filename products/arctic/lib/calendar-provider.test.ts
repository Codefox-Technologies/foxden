import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// A calendar link is downloaded through the shared address-pinned client, not fetch.
const pinned = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@codefox/shared/net/outbound.ts", async (orig) => ({
  ...((await orig()) as object),
  pinnedGet: pinned.get,
}));

// The in-memory branch: `lib/db.ts` takes it whenever DATABASE_URL is unset
// (same as `lib/db.mem.test.ts`).
delete process.env.DATABASE_URL;
process.env.AUTH_SECRET ??= "recall-calendar-provider-test-secret";
process.env.AUTH_GOOGLE_ID ??= "google-client-id";
process.env.AUTH_GOOGLE_SECRET ??= "google-client-secret";
process.env.AUTH_MICROSOFT_ID ??= "ms-client-id";
process.env.AUTH_MICROSOFT_SECRET ??= "ms-client-secret";

const { getValidAccessToken, listUpcomingMeetEventsFor } = await import("./calendar-provider");
const { clearIcsCache } = await import("./calendar-ics");
const { getCalendarConnection, markCalendarNeedsReconnect, upsertCalendarConnection } =
  await import("./db");
const { CalendarNeedsReconnectError, refreshNeedsReconnect } = await import("./calendar-shared");

import type { CalendarConnection } from "./db";

/**
 * Rotation, driven through the REAL caller rather than the persist function.
 *
 * `lib/db.mem.test.ts` and `lib/db.pg.test.ts` pin what
 * `updateCalendarAccessToken` STORES. That is one call below the line that
 * actually drops a token: deleting the 4th argument in `getValidAccessToken`, or
 * `refreshToken:` from `refreshMicrosoftAccessToken`'s return, leaves both of
 * those files green and the whole suite green. Entra rotates on every refresh,
 * so either deletion kills every Microsoft connection at ~90 days with no error
 * until the refresh that fails. These tests exist to fail on exactly that.
 */
describe("getValidAccessToken — the rotated token reaches the database", () => {
  const NOW = new Date("2026-09-09T12:00:00.000Z");

  function conn(over: Partial<CalendarConnection> = {}): CalendarConnection {
    return {
      userId: "u_rot_caller",
      orgId: "org_1",
      provider: "microsoft",
      googleEmail: "owner@codefox.ai",
      refreshToken: "rt_original",
      accessToken: "at_stale",
      // Already expired, so the freshness check cannot short-circuit the refresh.
      tokenExpiry: "2026-09-09T11:00:00.000Z",
      autoJoin: true,
      ...over,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    (globalThis as Record<string, unknown>).__recallCalMem = undefined;
  });

  it("persists the refresh token Entra hands back, not the one it was called with", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            access_token: "at_fresh",
            refresh_token: "rt_rotated",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    await upsertCalendarConnection(conn());
    const token = await getValidAccessToken(conn());

    expect(token).toBe("at_fresh");
    const stored = await getCalendarConnection("u_rot_caller");
    // The assertion the whole chain exists for.
    expect(stored?.refreshToken).toBe("rt_rotated");
    expect(stored?.accessToken).toBe("at_fresh");
  });

  it("keeps the stored token when the provider returns none — Google's shape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          // No `refresh_token`: Google does not rotate, and clearing the stored
          // one here would kill a working connection immediately.
          JSON.stringify({ access_token: "at_fresh_g", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    await upsertCalendarConnection(conn({ provider: "google", refreshToken: "rt_google" }));
    await getValidAccessToken(conn({ provider: "google", refreshToken: "rt_google" }));

    const stored = await getCalendarConnection("u_rot_caller");
    expect(stored?.refreshToken).toBe("rt_google");
    expect(stored?.accessToken).toBe("at_fresh_g");
  });

  it("does not refresh at all while the access token is still fresh", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const fresh = conn({
      accessToken: "at_still_good",
      tokenExpiry: new Date(NOW.getTime() + 10 * 60_000).toISOString(),
    });
    await upsertCalendarConnection(fresh);

    expect(await getValidAccessToken(fresh)).toBe("at_still_good");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("refreshNeedsReconnect: which refusals only a reconnect can fix", () => {
  it.each([
    // Google's body for a revoked or expired grant.
    `Google token refresh failed (400): {\n  "error": "invalid_grant",\n  "error_description": "Token has been expired or revoked."\n}`,
    // Entra, inactivity expiry.
    `Microsoft token refresh failed (400): {"error":"invalid_grant","error_description":"AADSTS700082: The refresh token has expired due to inactivity."}`,
    // Entra, MFA or conditional access.
    `Microsoft token refresh failed (400): {"error":"interaction_required","error_description":"AADSTS50076: Due to a configuration change..."}`,
    // An AADSTS code alone still classifies.
    `Microsoft token refresh failed (400): {"error":"unknown","error_description":"AADSTS70008: The provided authorization code or refresh token has expired"}`,
  ])("needs reconnect: %s", (message) => {
    expect(refreshNeedsReconnect(message)).toBe(true);
  });

  it.each([
    "Google token refresh failed (500): backend error",
    "Microsoft token refresh failed (429): too many requests",
    "Microsoft token refresh failed (503): AADSTS90033: temporarily unavailable",
    "fetch failed",
  ])("transient, left alone: %s", (message) => {
    expect(refreshNeedsReconnect(message)).toBe(false);
  });
});

describe("getValidAccessToken: a refused refresh token is marked, skipped, then cleared", () => {
  const NOW = new Date("2026-09-09T12:00:00.000Z");
  const stale: CalendarConnection = {
    userId: "u_dead_token",
    orgId: "org_1",
    provider: "google",
    googleEmail: "owner@codefox.ai",
    refreshToken: "rt_revoked",
    accessToken: "at_stale",
    tokenExpiry: "2026-09-09T11:00:00.000Z",
    autoJoin: true,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const refusal = () =>
    new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });

  it("marks the connection on invalid_grant and stops asking the provider", async () => {
    const fetchSpy = vi.fn(async () => refusal());
    vi.stubGlobal("fetch", fetchSpy);
    await upsertCalendarConnection(stale);

    await expect(getValidAccessToken(stale)).rejects.toBeInstanceOf(CalendarNeedsReconnectError);
    const marked = await getCalendarConnection(stale.userId);
    expect(marked?.needsReconnectAt).toBe(NOW.toISOString());

    // The next caller (the events route, the sync) reads the mark and never
    // reaches the provider.
    await expect(getValidAccessToken(marked!)).rejects.toBeInstanceOf(
      CalendarNeedsReconnectError
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("does not mark on a transient failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("backend error", { status: 503 })));
    await upsertCalendarConnection({ ...stale, userId: "u_transient" });

    await expect(getValidAccessToken({ ...stale, userId: "u_transient" })).rejects.not.toBeInstanceOf(
      CalendarNeedsReconnectError
    );
    expect((await getCalendarConnection("u_transient"))?.needsReconnectAt).toBeNull();
  });

  it("a reconnect clears the mark", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => refusal()));
    await upsertCalendarConnection(stale);
    await getValidAccessToken(stale).catch(() => {});
    expect((await getCalendarConnection(stale.userId))?.needsReconnectAt).not.toBeNull();

    await upsertCalendarConnection({ ...stale, refreshToken: "rt_new" });
    expect((await getCalendarConnection(stale.userId))?.needsReconnectAt).toBeNull();
  });

  it("a successful refresh clears the mark", async () => {
    await upsertCalendarConnection(stale);
    await markCalendarNeedsReconnect(stale.userId);
    expect((await getCalendarConnection(stale.userId))?.needsReconnectAt).not.toBeNull();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ access_token: "at_back", expires_in: 3600 }), { status: 200 })
      )
    );
    // A connection read before it was marked still refreshes; success heals it.
    expect(await getValidAccessToken(stale)).toBe("at_back");
    expect((await getCalendarConnection(stale.userId))?.needsReconnectAt).toBeNull();
  });
});

describe("a calendar link the provider stopped serving", () => {
  // An IP literal skips DNS, so the SSRF guard runs without a resolver.
  const link = (over: Partial<CalendarConnection> = {}): CalendarConnection => ({
    userId: "u_ics_revoked",
    orgId: "org_1",
    provider: "ics",
    googleEmail: "owner@codefox.ai",
    refreshToken: "https://93.184.216.34/private-secret/basic.ics",
    accessToken: null,
    tokenExpiry: null,
    autoJoin: true,
    ...over,
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearIcsCache();
    (globalThis as Record<string, unknown>).__recallCalMem = undefined;
  });

  it.each([401, 403, 404, 410])("marks needs_reconnect on %i and stops reading it", async (status) => {
    pinned.get.mockResolvedValue({ status, headers: {}, body: Buffer.from("gone") });
    await upsertCalendarConnection(link());
    const token = await getValidAccessToken(link());

    await expect(listUpcomingMeetEventsFor(link(), token)).rejects.toBeInstanceOf(CalendarNeedsReconnectError);
    const stored = await getCalendarConnection("u_ics_revoked");
    expect(stored?.needsReconnectAt).toBeTruthy();
    await expect(getValidAccessToken(stored!)).rejects.toBeInstanceOf(CalendarNeedsReconnectError);

    // Pasting a fresh link is the reconnect: it clears the mark.
    await upsertCalendarConnection(link({ refreshToken: "https://93.184.216.34/private-fresh/basic.ics" }));
    expect((await getCalendarConnection("u_ics_revoked"))?.needsReconnectAt).toBeNull();
  });

  it.each([429, 500, 503])("leaves a transient %i alone", async (status) => {
    pinned.get.mockResolvedValue({ status, headers: {}, body: Buffer.from("busy") });
    await upsertCalendarConnection(link());

    await expect(listUpcomingMeetEventsFor(link(), link().refreshToken)).rejects.not.toBeInstanceOf(
      CalendarNeedsReconnectError,
    );
    expect((await getCalendarConnection("u_ics_revoked"))?.needsReconnectAt).toBeFalsy();
  });
});
