import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssertionClaims, AssertionClient } from "../src/assertions/index.ts";
import { buildAuthorizeUrl, resetSeenJtis } from "../src/auth/codefox-client.ts";
import { sessionDigest } from "../src/auth/db-session.ts";
import type { DbSessionStore } from "../src/auth/db-session-store.ts";
import { createProductAuth, type CookieJar } from "../src/auth/product-auth.ts";

/**
 * A step-up through Codefox Admin (amendment S4 of Admin's assertion contract): a person signed in here with no
 * password confirms who they are by signing in at Admin again. The kit asks Admin for a fresh sign-in
 * (`prompt=login&max_age=0`) and marks the session only when the answer proves one: `auth_time` no earlier than
 * the click, the same person, the callback's own state and replay checks. Each attack it closes is named.
 */

type User = { id: string; email: string; passwordHash: string | null };

const BASE = "https://forms.test";
const ISSUER = "https://admin.test";
const ALICE: User = { id: "usr_alice", email: "Alice@Example.com", passwordHash: null };
const NOW_SEC = () => Math.floor(Date.now() / 1000);
/** The row Alice's cookie names: what the product is told to mark. */
const ALICE_ROW = sessionDigest("tok_alice");

afterEach(() => {
  resetSeenJtis();
  vi.useRealTimers();
});

function jar(): CookieJar & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get: (n) => (map.has(n) ? { value: map.get(n)! } : undefined),
    set: (n, value) => map.set(n, value),
    delete: (n) => map.delete(n),
  };
}

function kit(over: { claims?: Partial<AssertionClaims>; jti?: string } = {}) {
  const cookies = jar();
  const stamped: string[] = [];
  const minted: string[] = [];
  const sessions = {
    getSessionUser: async (_db: unknown, token: string) => (token === "tok_alice" ? ALICE : null),
    createSession: async (_db: unknown, userId: string) => (minted.push(userId), { token: "tok_new", expiresAt: new Date() }),
  } as unknown as DbSessionStore<User>;
  const client: AssertionClient = {
    redeem: async () => ({
      ok: true,
      expiresIn: 120,
      claims: {
        iss: ISSUER,
        aud: "pampas",
        sub: "idn_alice",
        exp: NOW_SEC() + 120,
        iat: NOW_SEC(),
        jti: over.jti ?? `asr_${Math.random()}`,
        email: "alice@example.com",
        name: "Alice",
        orgId: "org_1",
        app_user_id: "usr_alice",
        app_role: "admin",
        grants: [],
        auth_time: NOW_SEC(),
        ...over.claims,
      },
    }),
    verify: async () => ({ ok: false, code: "verify_failed" }),
    reportLink: async () => ({ ok: true }),
  };
  const auth = createProductAuth<User>({
    cookiePrefix: "pampas",
    baseUrl: () => BASE,
    defaultLanding: "/forms",
    db: () => ({}),
    sessions,
    users: { table: {}, email: {} },
    cookies: async () => cookies,
    headers: async () => new Headers(),
    redirect: (url: string) => {
      throw new Error(`redirect:${url}`);
    },
    isSameOrigin: (req) => (req.headers.get("origin") ?? BASE) === BASE,
    clientIp: () => undefined,
    rateLimit: () => true,
    mayUsePassword: () => true,
    codefoxConfig: () => ({ issuer: ISSUER, clientId: "pampas", redirectUri: `${BASE}/api/auth/codefox/callback` }),
    codefoxClient: () => client,
    decideAccess: async () => ({ allow: true, mode: "off" }) as never,
    needsSetup: async () => false,
    onStepUp: async (token) => void stamped.push(token),
  });

  const start = (next = "/settings", origin = BASE) =>
    auth.codefoxStepUp(
      new Request(`${BASE}/api/auth/codefox/step-up`, { method: "POST", headers: { origin }, body: new URLSearchParams({ next }) }),
    );
  /** Admin's answer arriving at the callback, with the state the step-up sent (or another). */
  const answer = (state?: string) => {
    const sent = state ?? JSON.parse(cookies.map.get("pampas_codefox_stepup") ?? "{}").state ?? "none";
    return auth.codefoxCallback(new Request(`${BASE}/api/auth/codefox/callback?code=c&state=${sent}`), async () => ALICE);
  };
  return { auth, cookies, stamped, minted, start, answer };
}

describe("starting a step-up", () => {
  it("asks Admin for a fresh sign-in, and parks the PKCE pair, its start time and the page", async () => {
    const { cookies, start } = kit();
    cookies.set("pampas_session", "tok_alice");
    const res = await start("/forms/frm_1/share");
    const location = new URL(res.headers.get("location")!);
    expect(`${location.origin}${location.pathname}`).toBe(`${ISSUER}/api/authorize`);
    expect(location.searchParams.get("prompt")).toBe("login");
    expect(location.searchParams.get("max_age")).toBe("0");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    const parked = JSON.parse(cookies.map.get("pampas_codefox_stepup")!);
    expect(parked.state).toBe(location.searchParams.get("state"));
    expect(Number(parked.startedAt)).toBeGreaterThan(NOW_SEC() - 5);
    expect(cookies.map.get("pampas_codefox_return")).toBe("/forms/frm_1/share");
  });

  it("refuses a step-up started from another site (a cross-origin POST)", async () => {
    const { cookies, start } = kit();
    cookies.set("pampas_session", "tok_alice");
    expect((await start("/settings", "https://evil.example")).status).toBe(403);
    expect(cookies.map.has("pampas_codefox_stepup")).toBe(false);
  });

  it("sends a signed-out browser to sign in, not to a step-up", async () => {
    const { cookies, start } = kit();
    expect((await start()).headers.get("location")).toBe(`${BASE}/login?next=%2Fsettings`);
    expect(cookies.map.has("pampas_codefox_stepup")).toBe(false);
  });

  it("never parks an off-origin page to come back to", async () => {
    const { cookies, start } = kit();
    cookies.set("pampas_session", "tok_alice");
    await start("//evil.example/x");
    expect(cookies.map.get("pampas_codefox_return")).toBe("/forms");
  });

  it("a product from before the amendment sends neither prompt nor max_age", () => {
    const url = new URL(buildAuthorizeUrl({ issuer: ISSUER, clientId: "pampas", redirectUri: "r" }, { state: "s", challenge: "c" }));
    expect(url.searchParams.has("prompt")).toBe(false);
    expect(url.searchParams.has("max_age")).toBe(false);
  });
});

describe("Admin's answer to a step-up", () => {
  it("a fresh sign-in by the same person marks this session, and lands back on the page", async () => {
    const { cookies, stamped, minted, start, answer } = kit();
    cookies.set("pampas_session", "tok_alice");
    await start("/forms/frm_1/share");
    const res = await answer();
    expect(res.headers.get("location")).toBe(`${BASE}/forms/frm_1/share`);
    expect(stamped).toEqual([ALICE_ROW]);
    // It confirmed a person; it signed nobody in.
    expect(minted).toEqual([]);
    expect(cookies.map.get("pampas_session")).toBe("tok_alice");
    expect(cookies.map.get("pampas_codefox_stepup")).toBe("");
  });

  it("attack: an Admin session that was already open (auth_time before the click) is refused", async () => {
    const { cookies, stamped, start, answer } = kit({ claims: { auth_time: NOW_SEC() - 3600 } });
    cookies.set("pampas_session", "tok_alice");
    await start("/settings");
    const res = await answer();
    expect(res.headers.get("location")).toBe(`${BASE}/settings?reauth=failed`);
    expect(stamped).toEqual([]);
  });

  it("attack: an assertion with no auth_time (an issuer that never proves a fresh sign-in) is refused", async () => {
    const { cookies, stamped, start, answer } = kit({ claims: { auth_time: undefined } });
    cookies.set("pampas_session", "tok_alice");
    await start();
    expect((await answer()).headers.get("location")).toBe(`${BASE}/settings?reauth=failed`);
    expect(stamped).toEqual([]);
  });

  it("attack: a replayed assertion (the same jti a second time) is refused, even with a fresh auth_time", async () => {
    const { cookies, stamped, start, answer } = kit({ jti: "asr_once" });
    cookies.set("pampas_session", "tok_alice");
    await start();
    await answer();
    expect(stamped).toEqual([ALICE_ROW]);
    await start();
    expect((await answer()).headers.get("location")).toBe(`${BASE}/settings?reauth=failed`);
    expect(stamped).toEqual([ALICE_ROW]);
  });

  it("attack: somebody else signing in at Admin does not confirm the person signed in here", async () => {
    const { cookies, stamped, start, answer } = kit({ claims: { app_user_id: "usr_mallory", email: "mallory@example.com" } });
    cookies.set("pampas_session", "tok_alice");
    await start();
    expect((await answer()).headers.get("location")).toBe(`${BASE}/settings?reauth=failed`);
    expect(stamped).toEqual([]);
  });

  it("before Admin linked them, the same address (any case) is the same person; another address is not", async () => {
    const same = kit({ claims: { app_user_id: null } });
    same.cookies.set("pampas_session", "tok_alice");
    await same.start();
    await same.answer();
    expect(same.stamped).toEqual([ALICE_ROW]);

    const other = kit({ claims: { app_user_id: null, email: "mallory@example.com" } });
    other.cookies.set("pampas_session", "tok_alice");
    await other.start();
    await other.answer();
    expect(other.stamped).toEqual([]);
  });

  it("attack: an answer whose state is not the step-up's (a forged or planted callback) marks nothing", async () => {
    const { cookies, stamped, minted, start, answer } = kit();
    cookies.set("pampas_session", "tok_alice");
    await start();
    const res = await answer("attacker_state");
    expect(res.headers.get("location")).toBe(`${BASE}/login?error=failed`);
    expect(stamped).toEqual([]);
    expect(minted).toEqual([]);
  });

  it("attack: a callback with no step-up begun here (a client claiming one) marks nothing", async () => {
    const { cookies, stamped, answer } = kit();
    cookies.set("pampas_session", "tok_alice");
    await answer("anything");
    expect(stamped).toEqual([]);
  });

  it("a step-up that took longer than ten minutes is refused", async () => {
    const { cookies, stamped, start, answer } = kit();
    cookies.set("pampas_session", "tok_alice");
    await start();
    vi.useFakeTimers({ now: Date.now() + 11 * 60 * 1000, toFake: ["Date"] });
    expect((await answer()).headers.get("location")).toBe(`${BASE}/settings?reauth=failed`);
    expect(stamped).toEqual([]);
  });

  it("a browser whose session ended meanwhile is sent to sign in, and nothing is marked", async () => {
    const { cookies, stamped, start, answer } = kit();
    cookies.set("pampas_session", "tok_alice");
    await start("/settings");
    cookies.set("pampas_session", "tok_gone");
    expect((await answer()).headers.get("location")).toBe(`${BASE}/login?next=%2Fsettings`);
    expect(stamped).toEqual([]);
  });
});
