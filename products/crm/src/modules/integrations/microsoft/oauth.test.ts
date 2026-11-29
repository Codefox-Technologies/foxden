import { describe, expect, it, vi } from "vitest";

const tenants = vi.hoisted(() => ({ list: ["11111111-aaaa-bbbb-cccc-000000000001"] }));
vi.mock("@/config/env", () => ({
  env: () => ({ APP_ORIGIN: "https://crm.example.test", APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef" }),
  microsoftMailConfig: () => ({
    clientId: "client-id",
    clientSecret: "client-secret",
    allowedTenants: tenants.list,
    redirectUri: "https://crm.example.test/api/integrations/microsoft/callback",
    tenantSegment: tenants.list.length === 1 ? tenants.list[0] : "organizations",
  }),
}));

const { allowedTenantOf, authorizeUrl, emailFromIdToken, exchangeCode, signState, verifyState, MICROSOFT_SCOPES } = await import(
  "./oauth"
);
const google = await import("@/modules/integrations/google/oauth");

function idToken(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "RS256" })}.${b64(payload)}.sig`;
}

describe("Microsoft 365 connect state", () => {
  it("round-trips the user it was signed for", () => {
    expect(verifyState(signState("usr_1"))).toBe("usr_1");
  });

  it("refuses a tampered subject, a foreign flow and a malformed state", () => {
    const state = signState("usr_1");
    expect(verifyState(state.replace("usr_1", "usr_2"))).toBeNull();
    expect(verifyState(state.replace("connect.", "login."))).toBeNull();
    expect(verifyState("connect.usr_1")).toBeNull();
    expect(verifyState(null)).toBeNull();
  });

  // Its own key purpose: a Google connect state for the same user is not a Microsoft one.
  it("does not accept a Google state", () => {
    expect(verifyState(google.signState("connect", "usr_1"))).toBeNull();
  });

  it("expires after fifteen minutes", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-04T10:00:00Z"));
      const state = signState("usr_1");
      vi.setSystemTime(new Date("2026-11-04T10:14:00Z"));
      expect(verifyState(state)).toBe("usr_1");
      vi.setSystemTime(new Date("2026-11-04T10:16:00Z"));
      expect(verifyState(state)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the consent URL", () => {
  it("asks read-only mail and calendar, offline, on the one allowed tenant, back to its own callback", () => {
    const url = new URL(authorizeUrl("usr_1"));
    expect(url.origin + url.pathname).toBe(
      "https://login.microsoftonline.com/11111111-aaaa-bbbb-cccc-000000000001/oauth2/v2.0/authorize",
    );
    expect(url.searchParams.get("scope")).toBe("openid email offline_access User.Read Mail.Read Calendars.Read User.ReadBasic.All");
    expect(MICROSOFT_SCOPES.some((s) => /Write|Send/i.test(s))).toBe(false);
    expect(url.searchParams.get("redirect_uri")).toBe("https://crm.example.test/api/integrations/microsoft/callback");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(verifyState(url.searchParams.get("state"))).toBe("usr_1");
  });

  it("spans `organizations` when several tenants are allowed", () => {
    tenants.list = ["t-one", "t-two"];
    try {
      expect(new URL(authorizeUrl("usr_1")).pathname).toBe("/organizations/oauth2/v2.0/authorize");
    } finally {
      tenants.list = ["11111111-aaaa-bbbb-cccc-000000000001"];
    }
  });
});

describe("the granted mailbox", () => {
  it("is admitted only from an allowed directory", () => {
    const allowed = ["t-one"];
    expect(allowedTenantOf(idToken({ tid: "T-ONE" }), allowed)).toBe("t-one");
    expect(allowedTenantOf(idToken({ tid: "t-other" }), allowed)).toBeNull();
    expect(allowedTenantOf(idToken({}), allowed)).toBeNull();
    expect(allowedTenantOf(undefined, allowed)).toBeNull();
  });

  it("falls back from email to preferred_username to upn", () => {
    expect(emailFromIdToken(idToken({ email: "Rep@Acme.test", preferred_username: "x@y.test" }))).toBe("rep@acme.test");
    expect(emailFromIdToken(idToken({ preferred_username: "rep@acme.test" }))).toBe("rep@acme.test");
    expect(emailFromIdToken(idToken({ upn: "rep@acme.test" }))).toBe("rep@acme.test");
    expect(emailFromIdToken(idToken({ name: "Rep" }))).toBeNull();
  });
});

describe("the code exchange, through the shared OAuth client", () => {
  it("posts to the tenant's token endpoint and answers in the snake_case shape the callback reads", async () => {
    const seen: { url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, body: String(init.body) });
      return new Response(JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 3600, id_token: "x.y.z" }), { status: 200 });
    });
    try {
      const t = await exchangeCode("the-code");
      expect(t).toMatchObject({ access_token: "at", refresh_token: "rt", id_token: "x.y.z" });
      expect(t.expires_in).toBeGreaterThan(3590);
      expect(seen[0]!.url).toBe("https://login.microsoftonline.com/11111111-aaaa-bbbb-cccc-000000000001/oauth2/v2.0/token");
      const body = new URLSearchParams(seen[0]!.body);
      expect([body.get("grant_type"), body.get("code"), body.get("redirect_uri")]).toEqual([
        "authorization_code",
        "the-code",
        "https://crm.example.test/api/integrations/microsoft/callback",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
