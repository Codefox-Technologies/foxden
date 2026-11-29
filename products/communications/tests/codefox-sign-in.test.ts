import { afterEach, describe, expect, it, vi } from "vitest";

// "Sign in with Codefox": the refusal paths that never reach the database or Admin.
const BASE_URL = "https://communications.example.test";
const baseEnv = {
  APP_SECRET: "0123456789abcdef0123456789abcdef",
  DATABASE_URL: "postgres://unused/communications_test",
  BASE_URL,
};

async function load(env: Record<string, string>) {
  process.env = { ...original, ...baseEnv, ...env };
  vi.resetModules();
  const start = await import("@/app/api/auth/codefox/start/route");
  const callback = await import("@/app/api/auth/codefox/callback/route");
  return { start: start.GET, callback: callback.GET };
}

const original = process.env;
afterEach(() => {
  process.env = original;
  vi.resetModules();
});

const cookies = (response: Response) => response.headers.getSetCookie();
const location = (response: Response) => response.headers.get("location");

describe("Codefox sign-in routes", () => {
  it("do not exist while CODEFOX_AUTH_ISSUER is unset", async () => {
    const { start, callback } = await load({});
    expect((await start(new Request(`${BASE_URL}/api/auth/codefox/start`))).status).toBe(404);
    expect((await callback(new Request(`${BASE_URL}/api/auth/codefox/callback?code=x&state=y`))).status).toBe(404);
  });

  it("start sends the browser to Admin with PKCE and keeps only a safe return path", async () => {
    const { start } = await load({ CODEFOX_AUTH_ISSUER: "https://admin.example.test/" });
    const response = await start(new Request(`${BASE_URL}/api/auth/codefox/start?next=%2Finbox%3Fid%3D1`));
    expect(response.status).toBe(303);
    const target = new URL(location(response)!);
    expect(target.origin + target.pathname).toBe("https://admin.example.test/api/authorize");
    expect(target.searchParams.get("client_id")).toBe("communications");
    expect(target.searchParams.get("redirect_uri")).toBe(`${BASE_URL}/api/auth/codefox/callback`);
    expect(target.searchParams.get("code_challenge_method")).toBe("S256");
    const set = cookies(response);
    expect(set.find((c) => c.startsWith("communications_codefox_oauth="))).toMatch(/HttpOnly.*SameSite=Lax.*Max-Age=600.*Secure/);
    expect(set.find((c) => c.startsWith("communications_codefox_return="))).toContain(encodeURIComponent("/inbox?id=1"));

    const offsite = await start(new Request(`${BASE_URL}/api/auth/codefox/start?next=%2F%2Fevil.example`));
    expect(cookies(offsite).find((c) => c.startsWith("communications_codefox_return="))).toMatch(/^communications_codefox_return=;.*Max-Age=0/);
  });

  it.each([
    ["no state cookie", "", "?code=c&state=s", "failed"],
    ["a mismatched state", JSON.stringify({ state: "other", verifier: "v" }), "?code=c&state=s", "failed"],
    ["no code", JSON.stringify({ state: "s", verifier: "v" }), "?state=s", "failed"],
    ["Admin refusing the grant", JSON.stringify({ state: "s", verifier: "v" }), "?error=no_grant&state=s", "refused"],
    ["any other authorize error", JSON.stringify({ state: "s", verifier: "v" }), "?error=access_denied&state=s", "failed"],
  ])("callback refuses %s without a session and clears both cookies", async (_case, state, query, reason) => {
    const { callback } = await load({ CODEFOX_AUTH_ISSUER: "https://admin.example.test" });
    const headers = state ? { cookie: `communications_codefox_oauth=${encodeURIComponent(state)}; communications_codefox_return=%2Finbox` } : undefined;
    const response = await callback(new Request(`${BASE_URL}/api/auth/codefox/callback${query}`, { headers }));
    expect(response.status).toBe(303);
    expect(location(response)).toBe(`${BASE_URL}/login?error=${reason}`);
    const set = cookies(response);
    expect(set.some((c) => c.startsWith("communications_session="))).toBe(false);
    expect(set.filter((c) => /^communications_codefox_(oauth|return)=;.*Max-Age=0/.test(c))).toHaveLength(2);
  });
});

// Dorian: the login page offered a password the people Admin added do not have.
describe("the sign-in page's password door", () => {
  it("is the form without Admin, a quiet link beside Admin while someone holds a password, and nothing otherwise", async () => {
    const { passwordDoor } = await import("@/lib/auth/codefox");
    expect(passwordDoor(false, false)).toBe("form");
    expect(passwordDoor(false, true)).toBe("form");
    expect(passwordDoor(true, true)).toBe("link");
    expect(passwordDoor(true, false)).toBe("none");
  });
});

// The live test: Admin's suite sign-out POSTed here and got a 404, so Culpeo kept its session.
describe("the back channel Admin signs a browser out on", () => {
  const post = (body: string) =>
    new Request(`${BASE_URL}/api/auth/codefox/backchannel-logout`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
  async function route(env: Record<string, string>) {
    process.env = { ...original, ...baseEnv, ...env };
    vi.resetModules();
    return (await import("@/app/api/auth/codefox/backchannel-logout/route")).POST;
  }

  it("does not exist while CODEFOX_AUTH_ISSUER is unset", async () => {
    expect((await (await route({}))(post("logout_token=x"))).status).toBe(404);
  });

  it("refuses a missing or forged logout token and ends nothing", async () => {
    const backchannel = await route({ CODEFOX_AUTH_ISSUER: "https://admin.example.test" });
    expect((await backchannel(post(""))).status).toBe(400);
    expect((await backchannel(post("logout_token=not.a.jwt"))).status).toBe(400);
  });
});

// A signed-out request for a staff page is sent to sign-in by the server, keeping where it was headed, instead of
// drawing an empty inbox that leaves only when its first API call answers 401.
describe("the staff pages' server gate", () => {
  it("sends a request with no session cookie to /login with its path as next, and lets a cookie through", async () => {
    process.env = { ...original, ...baseEnv };
    vi.resetModules();
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("@/proxy");
    const out = await proxy(new NextRequest(`${BASE_URL}/inbox?conversation=c_1&_rsc=abc`));
    expect(out.status).toBe(307);
    expect(out.headers.get("location")).toBe(`${BASE_URL}/login?next=${encodeURIComponent("/inbox?conversation=c_1")}`);
    const signedIn = await proxy(new NextRequest(`${BASE_URL}/settings`, { headers: { cookie: "communications_session=tok" } }));
    expect(signedIn.headers.get("location")).toBeNull();
  });
});
