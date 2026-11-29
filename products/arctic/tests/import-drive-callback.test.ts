import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
delete process.env.DATABASE_URL;
const mocks = vi.hoisted(() => ({ session: vi.fn(), exchange: vi.fn(), verify: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.session }));
vi.mock("@/lib/calendar", () => ({ appBaseUrl: () => "https://meet.example.test", verifyState: mocks.verify }));
vi.mock("@/lib/calendar-provider", () => ({ exchangeCodeFor: mocks.exchange }));
vi.mock("@/lib/people-images", () => ({ hasPhotoScope: () => false, refreshPeopleImagesForOrg: vi.fn() }));

const { GET } = await import("../app/api/calendar/callback/route");
const { getCalendarConnection, upsertCalendarConnection, getDriveConnection, deleteDriveConnection } = await import("@/lib/db");

const DRIVE = "https://www.googleapis.com/auth/drive.readonly";
const ctx = { userId: "drive-cb-user", orgId: "org-test", email: "test@example.com" };
const callback = () => GET(new Request("https://meet.example.test/api/calendar/callback?code=c&state=s"));
const location = (r: Response) => r.headers.get("location");

beforeEach(async () => {
  vi.resetAllMocks();
  await deleteDriveConnection(ctx.userId);
  mocks.session.mockResolvedValue(ctx);
  mocks.verify.mockReturnValue({ userId: ctx.userId, provider: "google", next: "drive" });
  mocks.exchange.mockResolvedValue({
    email: "drive@example.com",
    refreshToken: "rt",
    accessToken: "at",
    tokenExpiry: "2030-01-01T00:00:00.000Z",
    grantedScopes: ["openid", "email", DRIVE],
  });
});

describe("the Drive import's return from Google", () => {
  it("stores the grant in drive_connections and leaves the calendar connection alone", async () => {
    await upsertCalendarConnection({
      userId: ctx.userId,
      orgId: ctx.orgId,
      googleEmail: "cal@example.com",
      refreshToken: "cal-refresh",
      accessToken: "cal-access",
      tokenExpiry: null,
      autoJoin: false,
      grantedScopes: ["calendar-scope"],
      provider: "google",
    });
    const res = await callback();
    expect(location(res)).toBe("https://meet.example.test/?import=drive");
    expect(mocks.exchange).toHaveBeenCalledWith("google", "c");
    expect(await getDriveConnection(ctx.userId)).toMatchObject({
      googleEmail: "drive@example.com",
      refreshToken: "rt",
      grantedScopes: ["openid", "email", DRIVE],
    });
    expect(await getCalendarConnection(ctx.userId)).toMatchObject({
      googleEmail: "cal@example.com",
      refreshToken: "cal-refresh",
      grantedScopes: ["calendar-scope"],
    });
  });

  it("refuses a consent that left the Drive box unticked", async () => {
    mocks.exchange.mockResolvedValue({ email: null, refreshToken: "rt", accessToken: "at", tokenExpiry: "x", grantedScopes: ["openid", "email"] });
    expect(location(await callback())).toBe("https://meet.example.test/?import=drive-denied");
    expect(await getDriveConnection(ctx.userId)).toBeNull();
  });

  it("answers a denied consent, a state for someone else, and a failed exchange", async () => {
    const denied = await GET(new Request("https://meet.example.test/api/calendar/callback?error=access_denied&state=s"));
    expect(location(denied)).toBe("https://meet.example.test/?import=drive-denied");
    mocks.verify.mockReturnValue({ userId: "someone-else", provider: "google", next: "drive" });
    expect(location(await callback())).toBe("https://meet.example.test/?import=drive-error");
    mocks.verify.mockReturnValue({ userId: ctx.userId, provider: "google", next: "drive" });
    mocks.exchange.mockRejectedValue(new Error("invalid_grant"));
    expect(location(await callback())).toBe("https://meet.example.test/?import=drive-error");
    expect(await getDriveConnection(ctx.userId)).toBeNull();
  });
});
