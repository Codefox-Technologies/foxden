import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A manager's password reset link for a member, at the route.
 *
 * It is a People door like the role and status changes beside it: while
 * Codefox Admin manages people (`lib/people-from-admin.ts`) it refuses with
 * the same sentence, naming Admin's People page, and no link is made. An
 * Arctic that manages its own people is unchanged.
 */

const mocks = vi.hoisted(() => ({ getSessionCtx: vi.fn(), createResetLink: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/password-accounts", () => ({ createResetLink: mocks.createResetLink, RESET_TTL_HOURS: 24 }));
vi.mock("@/lib/deployment", async (original) => ({
  ...(await original<typeof import("@/lib/deployment")>()),
  passwordConfigured: () => true,
}));

const { POST } = await import("@/app/api/settings/members/[id]/reset-link/route");

const manager = { userId: "u_1", orgId: "org_a", role: "admin" as const, email: "boss@a.test" };
const member = { ...manager, userId: "u_2", role: "member" as const };

const post = () =>
  POST(new Request("http://app.test/api/settings/members/u_9/reset-link", { method: "POST" }), {
    params: Promise.resolve({ id: "u_9" }),
  });

/** Everything `PEOPLE_MANAGED_BY=admin` needs to mean what it says. */
const ADMIN_MANAGES_PEOPLE: Record<string, string> = {
  PEOPLE_MANAGED_BY: "admin",
  CODEFOX_AUTH_ISSUER: "https://admin.example.test",
  CODEFOX_AUTH_ORIGIN: "https://admin.example.test",
  CODEFOX_AUTH_FEED_SECRET: "feed-secret",
  ACCESS_ENFORCEMENT: "enforce",
};

beforeEach(() => {
  mocks.getSessionCtx.mockReset().mockResolvedValue(manager);
  mocks.createResetLink.mockReset().mockResolvedValue({ token: "tok", expiresAt: "2026-11-13T00:00:00.000Z" });
  for (const key of [...Object.keys(ADMIN_MANAGES_PEOPLE), "ARCTIC_ADMISSION", "MEMBERSHIP_ADMIN_URL", "APP_URL", "PUBLIC_BASE_URL"]) {
    vi.stubEnv(key, "");
  }
});

afterEach(() => vi.unstubAllEnvs());

describe("POST /api/settings/members/[id]/reset-link", () => {
  it("makes a link for a manager while Arctic manages its own people", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect((await res.json()).url).toContain("/signin?reset=tok");
    expect(mocks.createResetLink).toHaveBeenCalledWith({ orgId: "org_a", userId: "u_9", createdBy: "u_1" });
  });

  it("refuses a member", async () => {
    mocks.getSessionCtx.mockResolvedValue(member);
    expect((await post()).status).toBe(403);
    expect(mocks.createResetLink).not.toHaveBeenCalled();
  });

  it("refuses while Codefox Admin manages people, naming Admin's People page, and makes no link", async () => {
    for (const [key, value] of Object.entries(ADMIN_MANAGES_PEOPLE)) vi.stubEnv(key, value);
    const res = await post();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("https://admin.example.test/people");
    expect(mocks.createResetLink).not.toHaveBeenCalled();
  });

  it("stays open when the switch cannot mean what it says (Admin not connected)", async () => {
    vi.stubEnv("PEOPLE_MANAGED_BY", "admin");
    expect((await post()).status).toBe(200);
  });
});
