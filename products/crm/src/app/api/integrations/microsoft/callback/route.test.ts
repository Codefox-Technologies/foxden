import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Microsoft 365 callback finishes a connect only for the person who asked,
 * in their own session, and only for a mailbox in an allowed directory. Only
 * the environment, Entra's token endpoint and Graph's `/me` are faked; the
 * signed state is the real one.
 */

vi.mock("@/config/env", () => ({
  env: () => ({ APP_ORIGIN: "https://crm.test", APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef" }),
  microsoftMailConfig: () => ({
    clientId: "client",
    clientSecret: "secret",
    allowedTenants: ["t-one"],
    redirectUri: "https://crm.test/api/integrations/microsoft/callback",
    tenantSegment: "t-one",
  }),
}));

const A = { id: "usr_a", email: "a@acme.test", name: "A", role: "member" };
const B = { id: "usr_b", email: "b@acme.test", name: "B", role: "member" };
const browser = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/session", () => ({ getAllowedUser: async () => browser.user }));

const claims = vi.hoisted(() => ({ tid: "t-one" as string }));
const exchangeCode = vi.hoisted(() =>
  vi.fn(async () => ({
    access_token: "at",
    refresh_token: "rt",
    expires_in: 3600,
    id_token: `e30.${Buffer.from(JSON.stringify({ tid: claims.tid, preferred_username: "a@acme.test" })).toString("base64url")}.sig`,
  })),
);
vi.mock("@/modules/integrations/microsoft/oauth", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  exchangeCode,
}));
vi.mock("@/modules/integrations/microsoft/graph", () => ({ graphMe: async () => "a.mailbox@acme.test" }));
const saveConnection = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/modules/integrations/microsoft/connection", () => ({ saveConnection }));
vi.mock("@/db/client", () => ({ db: { transaction: async (run: (tx: object) => unknown) => run({}) } }));

const { signState } = await import("@/modules/integrations/microsoft/oauth");
const { GET } = await import("./route");

const callback = (state: string | null) =>
  GET(new NextRequest(`https://crm.test/api/integrations/microsoft/callback?code=c${state ? `&state=${encodeURIComponent(state)}` : ""}`));

beforeEach(() => {
  browser.user = null;
  claims.tid = "t-one";
  exchangeCode.mockClear();
  saveConnection.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("the Microsoft 365 connect callback", () => {
  it("stores the grant for the person who asked, with the mailbox Graph names and its tenant", async () => {
    browser.user = A;
    const res = await callback(signState(A.id));
    expect(res.headers.get("location")).toBe("https://crm.test/settings/integrations?microsoft=connected");
    expect(saveConnection).toHaveBeenCalledWith({}, A.id, expect.objectContaining({ refresh_token: "rt" }), "a.mailbox@acme.test", "t-one");
  });

  it("refuses a colleague's browser finishing somebody else's consent, before asking Microsoft", async () => {
    browser.user = B;
    const res = await callback(signState(A.id));
    expect(res.headers.get("location")).toBe("https://crm.test/settings/integrations?microsoft=error");
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(saveConnection).not.toHaveBeenCalled();
  });

  it("refuses a missing or forged state", async () => {
    browser.user = A;
    expect((await callback(null)).headers.get("location")).toMatch(/microsoft=error$/);
    expect((await callback(`${signState(A.id)}x`)).headers.get("location")).toMatch(/microsoft=error$/);
    expect(saveConnection).not.toHaveBeenCalled();
  });

  it("refuses a mailbox from a directory ENTRA_ALLOWED_TENANTS does not admit", async () => {
    browser.user = A;
    claims.tid = "t-elsewhere";
    const res = await callback(signState(A.id));
    expect(res.headers.get("location")).toMatch(/microsoft=error$/);
    expect(saveConnection).not.toHaveBeenCalled();
  });
});
