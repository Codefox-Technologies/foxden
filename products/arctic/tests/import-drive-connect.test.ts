import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
delete process.env.DATABASE_URL;
process.env.AUTH_SECRET = "drive-connect-test-secret";
process.env.GOOGLE_CLIENT_ID = "client-id.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "client-secret";
process.env.APP_URL = "https://meet.example.test";
delete process.env.PLAYGROUND_MODE;
const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.session }));

const { GET } = await import("../app/api/meetings/import/drive/connect/route");
const { verifyState } = await import("@/lib/calendar");

beforeEach(() => {
  mocks.session.mockResolvedValue({ userId: "u1", orgId: "o1", role: "member", email: "u1@example.com" });
});

describe("GET /api/meetings/import/drive/connect", () => {
  it("sends the person to a consent for Drive alone, signed as the Drive flow", async () => {
    const res = await GET();
    expect(res.status).toBe(307);
    const url = new URL(res.headers.get("location")!);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const scopes = url.searchParams.get("scope")!.split(" ");
    expect(scopes).toContain("https://www.googleapis.com/auth/drive.readonly");
    expect(scopes.some((s) => s.includes("calendar"))).toBe(false);
    expect(url.searchParams.has("include_granted_scopes")).toBe(false);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("redirect_uri")).toBe("https://meet.example.test/api/calendar/callback");
    expect(verifyState(url.searchParams.get("state"))).toEqual({ userId: "u1", provider: "google", next: "drive" });
  });

  it("answers 401 with no session", async () => {
    mocks.session.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });
});
