import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
delete process.env.DATABASE_URL;
const mocks = vi.hoisted(() => ({ session: vi.fn(), exchange: vi.fn(), verify: vi.fn(), fetchIcs: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.session }));
vi.mock("@/lib/calendar", () => ({ appBaseUrl: () => "https://meet.example.test", verifyState: mocks.verify }));
vi.mock("@/lib/calendar-provider", () => ({ exchangeCodeFor: mocks.exchange }));
vi.mock("@/lib/people-images", () => ({ hasPhotoScope: () => false, refreshPeopleImagesForOrg: vi.fn() }));
vi.mock("@/lib/calendar-ics", () => ({
  fetchIcs: mocks.fetchIcs, normalizeIcsUrl: (url: string) => url,
  occurrencesIn: () => [], IcsFetchError: class extends Error {},
}));

const { GET } = await import("../app/api/calendar/callback/route");
const { POST } = await import("../app/api/calendar/connect-link/route");
const { getCalendarConnection, deleteCalendarConnection, setCalendarAutoJoinRule } = await import("@/lib/db");
const ctx = { userId: "consent-test", orgId: "org-test", email: "test@example.com" };

beforeEach(async () => {
  vi.resetAllMocks();
  await deleteCalendarConnection(ctx.userId);
  mocks.session.mockResolvedValue(ctx);
  mocks.verify.mockReturnValue({ userId: ctx.userId, provider: "google" });
  mocks.exchange.mockResolvedValue({ email: ctx.email, refreshToken: "test-refresh", accessToken: "test-access", tokenExpiry: null, grantedScopes: [] });
  mocks.fetchIcs.mockResolvedValue([]);
});

describe("calendar consent and automatic attendance", () => {
  for (const provider of ["google", "microsoft", "ics"] as const) {
    it(`${provider} imports without automatic attendance and preserves an explicit rule on reconnect`, async () => {
      mocks.verify.mockReturnValue({ userId: ctx.userId, provider });
      const connect = () => provider === "ics"
        ? POST(new Request("https://meet.example.test/api/calendar/connect-link", {
          method: "POST", headers: { "content-type": "application/json", origin: "https://meet.example.test" },
          body: JSON.stringify({ url: "https://calendar.example.test/private.ics" }),
        }))
        : GET(new Request("https://meet.example.test/api/calendar/callback?code=test&state=test"));
      const response = await connect();
      expect(response.status).toBe(provider === "ics" ? 200 : 307);
      expect(await getCalendarConnection(ctx.userId)).toMatchObject({ provider, autoJoin: false, autoJoinRule: "none" });
      await setCalendarAutoJoinRule(ctx.userId, "organizer_only");
      await connect();
      expect(await getCalendarConnection(ctx.userId)).toMatchObject({ autoJoin: true, autoJoinRule: "organizer_only" });
    });
  }

  it("returns a flow that began on the Booking view to that view", async () => {
    mocks.verify.mockReturnValue({ userId: ctx.userId, provider: "google", next: "booking" });
    const granted = await GET(new Request("https://meet.example.test/api/calendar/callback?code=test&state=test"));
    expect(granted.headers.get("location")).toBe("https://meet.example.test/?view=booking&calendar=connected");
    const denied = await GET(new Request("https://meet.example.test/api/calendar/callback?error=access_denied&state=test"));
    expect(denied.headers.get("location")).toBe("https://meet.example.test/?view=booking&calendar=denied");
  });

  it("does not exchange or store a grant belonging to another signed-in person", async () => {
    mocks.verify.mockReturnValue({ userId: "other", provider: "google" });
    const response = await GET(new Request("https://meet.example.test/api/calendar/callback?code=test&state=test"));
    expect(response.headers.get("location")).toContain("calendar=error");
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(await getCalendarConnection(ctx.userId)).toBeNull();
  });
});
