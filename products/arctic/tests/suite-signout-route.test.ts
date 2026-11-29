import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The suite sign-out at its HTTP boundary: where the browser is sent, and the
 * broadcast cookie it carries. The provider leg must be standard OIDC
 * RP-Initiated Logout against the provider's own end_session_endpoint (never
 * Auth0's /v2/logout), and a provider that cannot be asked must not stop
 * Arctic's own sign-out or the broadcast.
 */
const mocks = vi.hoisted(() => ({ config: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/app-config", () => ({ config: mocks.config }));

const { GET, POST } = await import("@/app/api/auth/suite-signout/route");
const { mintSessionCookie } = await import("@/lib/codefox-sso");
const { resetCodefoxAdminProbes } = await import("@codefox/shared/auth/codefox-client.ts");

const ISSUER = "https://id.acme.ai";
const SETTINGS: Record<string, string> = { AUTH_OIDC_ISSUER: ISSUER, AUTH_OIDC_ID: "acme-meet" };
const saved = { ...process.env };

beforeEach(() => {
  process.env.APP_URL = "https://meet.acme.ai";
  process.env.SUITE_SIGNOUT_COOKIE = "acme_logout";
  process.env.AUTH_OIDC_ID = "acme-meet";
  process.env.AUTH_OIDC_ISSUER = ISSUER;
  delete process.env.AUTH_GOOGLE_ID;
  delete process.env.CODEFOX_AUTH_ISSUER;
  mocks.config.mockReset().mockImplementation((k: string) => SETTINGS[k]);
});

afterEach(() => {
  process.env = { ...saved };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const signOut = () => GET(new Request("https://meet.acme.ai/api/auth/suite-signout"));

function stubDiscovery(doc: unknown, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(doc), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("GET /api/auth/suite-signout", () => {
  it("ends the provider session through its end_session_endpoint and broadcasts", async () => {
    stubDiscovery({ issuer: ISSUER, end_session_endpoint: `${ISSUER}/logout` });
    const res = await signOut();
    const location = new URL(res.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://id.acme.ai/logout");
    expect(location.searchParams.get("client_id")).toBe("acme-meet");
    expect(location.searchParams.get("post_logout_redirect_uri")).toBe("https://meet.acme.ai");
    expect(location.pathname).not.toContain("/v2/logout");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^acme_logout=\d+/);
    expect(cookie).toContain("Domain=.acme.ai");
  });

  it("still signs out here and broadcasts when the provider cannot be asked, and says so", async () => {
    stubDiscovery({}, 503);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await signOut();
    expect(res.headers.get("location")).toBe("https://meet.acme.ai/signin?signed_out=1");
    expect(res.headers.get("set-cookie") ?? "").toMatch(/^acme_logout=\d+/);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("HTTP 503"));
  });

  it("never follows a discovery document that points the browser elsewhere", async () => {
    stubDiscovery({ issuer: ISSUER, end_session_endpoint: "https://evil.example/logout" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await signOut();
    expect(res.headers.get("location")).toBe("https://meet.acme.ai/signin?signed_out=1");
  });

  it("does not call the provider when the OIDC door is not configured", async () => {
    delete process.env.AUTH_OIDC_ID;
    process.env.AUTH_GOOGLE_ID = "g";
    const fetchMock = stubDiscovery({ issuer: ISSUER, end_session_endpoint: `${ISSUER}/logout` });
    const res = await signOut();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe("https://meet.acme.ai/signin?signed_out=1");
  });

  it("is the /signin redirect outside a suite, marked signed out so the page does not start a sign-in", async () => {
    delete process.env.SUITE_SIGNOUT_COOKIE;
    const fetchMock = stubDiscovery({ issuer: ISSUER, end_session_endpoint: `${ISSUER}/logout` });
    const res = await signOut();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe("https://meet.acme.ai/signin?signed_out=1");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

// The live test: Arctic's sign-out cleared only its own cookie, Admin's session stayed, and the next
// visit signed the person straight back in. The user menu now POSTs here, and a Codefox session goes on to Admin.
describe("POST /api/auth/suite-signout", () => {
  const SECRET = "suite-signout-test-secret-at-least-32-chars";
  const USER = { id: "usr_1", email: "tamsin@larkmoor.test", name: "Tamsin", image: null, orgId: "org_1", role: "member" as const };

  beforeEach(() => {
    delete process.env.SUITE_SIGNOUT_COOKIE;
    process.env.AUTH_SECRET = SECRET;
    process.env.CODEFOX_AUTH_ISSUER = "https://admin.acme.ai";
    resetCodefoxAdminProbes();
  });

  async function post(sid: string | null, origin = "https://meet.acme.ai") {
    const session = await mintSessionCookie(USER, { APP_URL: "https://meet.acme.ai", AUTH_SECRET: SECRET }, sid);
    return POST(new Request("https://meet.acme.ai/api/auth/suite-signout", {
      method: "POST",
      headers: { origin, cookie: `${session.name}=${session.value}` },
    }));
  }

  it("sends a Codefox session to Admin's end-session with its sid, and clears this app's session", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("ok", { status: 200 })));
    const res = await post("sid_1");
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://admin.acme.ai/api/end-session");
    expect(location.searchParams.get("client_id")).toBe("recall");
    expect(location.searchParams.get("logout_hint")).toBe("sid_1");
    expect(location.searchParams.get("post_logout_redirect_uri")).toBe("https://meet.acme.ai/signin?signed_out=all");
    expect(res.headers.getSetCookie().some((c) => /^__Secure-authjs\.session-token=;.*Max-Age=0.*Secure/i.test(c))).toBe(true);
  });

  it("lands a session with no sid (a password or Google sign-in) on the signed-out page", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await post(null);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe("https://meet.acme.ai/signin?signed_out=1");
    expect(res.headers.getSetCookie().some((c) => c.startsWith("__Secure-authjs.session-token=;"))).toBe(true);
  });

  it("does not strand the person at an Admin that is not answering", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await post("sid_1");
    expect(res.headers.get("location")).toBe("https://meet.acme.ai/signin?signed_out=1");
  });

  it("refuses a cross-origin form, which would sign a person out from another site", async () => {
    expect((await post("sid_1", "https://evil.example")).status).toBe(403);
  });
});
