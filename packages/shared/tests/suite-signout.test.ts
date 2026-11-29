import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { calculateJwkThumbprint, type JWK } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BACKCHANNEL_LOGOUT_EVENT, type AssertionClient } from "../src/assertions/index.ts";
import { resetSeenJtis, shouldAutoStartCodefox } from "../src/auth/codefox-client.ts";
import { createDbSessionStore } from "../src/auth/db-session-store.ts";
import { createProductAuth, type CookieJar } from "../src/auth/product-auth.ts";

/**
 * Suite sign-in and sign-out in the per-product kit (amendment S3 of Admin's assertion contract): a Codefox
 * session keeps its `sid`, signing out sends the browser on to Admin, Admin's logout token ends exactly the
 * sessions of that browser, and the sign-in page goes straight to Admin unless a person must read it.
 * Against drizzle's real query builder (pg-proxy) over an in-memory table, as `product-auth.test.ts` is.
 */

const users = pgTable("users", { id: text("id").primaryKey(), email: text("email").notNull(), passwordHash: text("password_hash") });
const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  expiresAt: timestamp("expires_at").notNull(),
  codefoxSid: text("codefox_sid"),
});
type User = typeof users.$inferSelect;

const BASE = "https://sign.test";
const ISSUER = "https://admin.test";
const NOW_SEC = () => Math.floor(Date.now() / 1000);
const b64u = (v: string) => Buffer.from(v, "utf8").toString("base64url");
const keys = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
let KID = "";

beforeAll(async () => {
  KID = await calculateJwkThumbprint(keys.publicKey.export({ format: "jwk" }) as JWK, "sha256");
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetSeenJtis();
});

/** Admin's JWKS, served to the kit's verifier through the global fetch it uses. */
function serveJwks() {
  vi.stubGlobal("fetch", (async (input: RequestInfo | URL) => {
    if (!String(input).startsWith(`${ISSUER}/.well-known/jwks.json`)) throw new Error(`unexpected fetch ${String(input)}`);
    const jwk = keys.publicKey.export({ format: "jwk" }) as JWK;
    return Response.json({ keys: [{ ...jwk, kid: KID, use: "sig", alg: "EdDSA" }] });
  }) as typeof fetch);
}

function logoutToken(sid: string, over: { aud?: string; key?: typeof keys.privateKey } = {}): string {
  const head = b64u(JSON.stringify({ alg: "EdDSA", kid: KID, typ: "logout+jwt" }));
  const body = b64u(
    JSON.stringify({
      iss: ISSUER,
      aud: over.aud ?? "corsac",
      sub: "idn_alice",
      sid,
      jti: `lgt_${sid}`,
      iat: NOW_SEC(),
      exp: NOW_SEC() + 120,
      events: { [BACKCHANNEL_LOGOUT_EVENT]: {} },
    }),
  );
  return `${head}.${body}.${cryptoSign(null, Buffer.from(`${head}.${body}`), over.key ?? keys.privateKey).toString("base64url")}`;
}

type Row = { user_id: string; codefox_sid: string | null };

function fakeDb(rows: Map<string, Row>) {
  return drizzle(async (query, params) => {
    if (query.startsWith('insert into "sessions"')) {
      const [id, userId, , , , sid] = params as [string, string, unknown, unknown, unknown, string | null];
      rows.set(id, { user_id: userId, codefox_sid: sid ?? null });
      return { rows: [] };
    }
    if (query.startsWith('select "codefox_sid"')) {
      const row = rows.get(params[0] as string);
      return { rows: row ? [[row.codefox_sid]] : [] };
    }
    if (query.startsWith('delete from "sessions" where "sessions"."codefox_sid"')) {
      const ended: string[][] = [];
      for (const [id, row] of rows) if (row.codefox_sid === params[0]) (rows.delete(id), ended.push([id]));
      return { rows: ended };
    }
    if (query.startsWith('delete from "sessions"')) {
      rows.delete(params[0] as string);
      return { rows: [] };
    }
    return { rows: [] };
  });
}

function jar(): CookieJar & { map: Map<string, { value: string }> } {
  const map = new Map<string, { value: string }>();
  return { map, get: (n) => map.get(n), set: (n, value) => map.set(n, { value }), delete: (n) => map.delete(n) };
}

function kit(opts: { codefox?: boolean; adminUp?: boolean } = {}) {
  const rows = new Map<string, Row>();
  const cookies = jar();
  const db = fakeDb(rows);
  const codefox = opts.codefox ?? true;
  const probes: string[] = [];
  const probeFetch = (async (input: RequestInfo | URL) => {
    probes.push(String(input));
    if (opts.adminUp === false) throw new TypeError("fetch failed");
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const config = { issuer: ISSUER, clientId: "corsac", redirectUri: `${BASE}/api/auth/codefox/callback` };
  const client: AssertionClient = {
    redeem: async () => ({
      ok: true,
      expiresIn: 120,
      claims: {
        iss: ISSUER,
        aud: "corsac",
        sub: "idn_alice",
        exp: NOW_SEC() + 120,
        iat: NOW_SEC(),
        jti: `asr_${Math.random()}`,
        email: "alice@example.com",
        name: "Alice",
        orgId: "org_1",
        app_user_id: "u1",
        app_role: "member",
        grants: [],
        sid: "sid_browser_one",
      },
    }),
    verify: async () => ({ ok: false, code: "verify_failed" }),
    reportLink: async () => ({ ok: true }),
  };
  const auth = createProductAuth<User>({
    cookiePrefix: "demo",
    baseUrl: () => BASE,
    defaultLanding: "/home",
    db: () => db,
    sessions: createDbSessionStore({ sessions, users }),
    users: { table: users, email: users.email },
    cookies: async () => cookies,
    headers: async () => new Headers(),
    redirect: (url: string) => {
      throw new Error(`redirect:${url}`);
    },
    isSameOrigin: (req) => (req.headers.get("origin") ?? BASE) === BASE,
    clientIp: () => undefined,
    rateLimit: () => true,
    mayUsePassword: () => true,
    codefoxConfig: () => (codefox ? config : null),
    codefoxClient: () => (codefox ? client : null),
    decideAccess: async () => ({ allow: true, mode: "off" }) as never,
    needsSetup: async () => false,
    probeFetch,
  });

  async function signInWithCodefox() {
    cookies.set("demo_codefox_oauth", JSON.stringify({ state: "st", verifier: "v".repeat(43) }));
    return auth.codefoxCallback(new Request(`${BASE}/api/auth/codefox/callback?code=c&state=st`), async () => ({
      id: "u1",
      email: "alice@example.com",
      passwordHash: null,
    }));
  }
  return { auth, rows, cookies, signInWithCodefox, probes };
}

const logoutRequest = () => new Request(`${BASE}/api/auth/logout`, { method: "POST", headers: { origin: BASE } });
const backchannel = (body: Record<string, string>) =>
  new Request(`${BASE}/api/auth/codefox/backchannel-logout`, { method: "POST", body: new URLSearchParams(body) });

describe("a Codefox session", () => {
  it("keeps the browser's suite session (sid) from the assertion", async () => {
    const { rows, signInWithCodefox } = kit();
    expect((await signInWithCodefox()).status).toBe(303);
    expect([...rows.values()]).toEqual([{ user_id: "u1", codefox_sid: "sid_browser_one" }]);
  });

  it("signing out ends this session, then sends the browser to Admin to sign out of every product", async () => {
    const { auth, rows, cookies, signInWithCodefox } = kit();
    await signInWithCodefox();
    const res = await auth.logout(logoutRequest());
    expect(rows.size).toBe(0);
    expect(cookies.get("demo_session")?.value).toBe("");
    const location = new URL(res.headers.get("location")!);
    expect(`${location.origin}${location.pathname}`).toBe(`${ISSUER}/api/end-session`);
    expect(location.searchParams.get("client_id")).toBe("corsac");
    expect(location.searchParams.get("logout_hint")).toBe("sid_browser_one");
    // `all`: Admin confirms every product was reached by sending the browser back with it.
    expect(location.searchParams.get("post_logout_redirect_uri")).toBe(`${BASE}/login?signed_out=all`);
  });

  it("while Admin is not answering, signing out ends this session and stays here (no stranding on Admin's error)", async () => {
    const { auth, rows, signInWithCodefox } = kit({ adminUp: false });
    await signInWithCodefox();
    const res = await auth.logout(logoutRequest());
    expect(rows.size).toBe(0);
    expect(res.headers.get("location")).toBe(`${BASE}/login?signed_out=1`);
  });

  it("a session with no sid (password, from before, an issuer that sends none) lands signed out, never on a page that signs straight back in", async () => {
    const { auth, cookies } = kit();
    // A cookie whose row carries no sid: what the password door mints, and every session from before the column.
    cookies.set("demo_session", "ses_password");
    const res = await auth.logout(logoutRequest());
    expect(res.headers.get("location")).toBe(`${BASE}/login?signed_out=1`);
    // ...and that page does not start a sign-in by itself.
    expect((await auth.codefoxLoginState({ signed_out: "1" })).start).toBeNull();
  });
});

describe("Admin's logout token (the back channel)", () => {
  it("ends every session of that browser and no other", async () => {
    serveJwks();
    const { auth, rows } = kit();
    rows.set("a1", { user_id: "u1", codefox_sid: "sid_browser_one" });
    rows.set("a2", { user_id: "u2", codefox_sid: "sid_browser_one" });
    rows.set("b1", { user_id: "u1", codefox_sid: "sid_browser_two" });
    rows.set("p1", { user_id: "u1", codefox_sid: null });
    const res = await auth.backchannelLogout(backchannel({ logout_token: logoutToken("sid_browser_one") }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect([...rows.keys()].sort()).toEqual(["b1", "p1"]);
  });

  it("refuses a forged token and ends nothing (anyone can POST here; only Admin's keys sign)", async () => {
    serveJwks();
    const { auth, rows } = kit();
    rows.set("a1", { user_id: "u1", codefox_sid: "sid_browser_one" });
    const forged = await auth.backchannelLogout(
      backchannel({ logout_token: logoutToken("sid_browser_one", { key: stranger.privateKey }) }),
    );
    expect(forged.status).toBe(400);
    const elsewhere = await auth.backchannelLogout(
      backchannel({ logout_token: logoutToken("sid_browser_one", { aud: "fennec" }) }),
    );
    expect(elsewhere.status).toBe(400);
    expect((await auth.backchannelLogout(backchannel({}))).status).toBe(400);
    expect(rows.size).toBe(1);
  });

  it("is not there while central sign-in is off", async () => {
    const { auth } = kit({ codefox: false });
    expect((await auth.backchannelLogout(backchannel({ logout_token: "x" }))).status).toBe(404);
  });
});

describe("the sign-in page", () => {
  const q = (s: string) => Object.fromEntries(new URLSearchParams(s));

  it("goes straight to Admin while Codefox is on and Admin answers, keeping where the person was headed", async () => {
    const { auth } = kit();
    expect(await auth.codefoxLoginState(q(""))).toEqual({ start: "/api/auth/codefox/start", adminDown: false });
    expect((await auth.codefoxLoginState(q("next=/documents/7"))).start).toBe("/api/auth/codefox/start?next=%2Fdocuments%2F7");
  });

  it("drops a hostile next (never an open redirect through the auto-start)", async () => {
    const { auth } = kit();
    expect((await auth.codefoxLoginState(q("next=https://evil.example"))).start).toBe("/api/auth/codefox/start");
  });

  it("draws itself after a refusal, a sign-out of either kind, or for the password door, and when Codefox is off", async () => {
    const { auth } = kit();
    for (const query of ["error=refused", "signed_out=1", "signed_out=all", "local=1"]) {
      expect(await auth.codefoxLoginState(q(query)), query).toEqual({ start: null, adminDown: false });
    }
    expect(await kit({ codefox: false }).auth.codefoxLoginState(q(""))).toEqual({ start: null, adminDown: false });
    expect(shouldAutoStartCodefox(false, q(""))).toBe(false);
  });

  it("while Admin is not answering, draws itself with the password door instead of sending everyone to an error (invariant 1)", async () => {
    const { auth } = kit({ adminUp: false });
    expect(await auth.codefoxLoginState(q("next=/documents"))).toEqual({ start: null, adminDown: true });
  });

  it("asks Admin's health address, and remembers the answer instead of knocking on every page view", async () => {
    const { auth, probes } = kit();
    await auth.codefoxLoginState(q(""));
    await auth.codefoxLoginState(q(""));
    await auth.codefoxLoginState(q("next=/x"));
    expect(probes).toEqual([`${ISSUER}/api/health`]);
  });
});
