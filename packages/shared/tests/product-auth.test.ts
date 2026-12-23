import { createHash } from "node:crypto";
import { isNull } from "drizzle-orm";
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { beforeAll, describe, expect, it } from "vitest";
import { createDbSessionStore } from "../src/auth/db-session-store.ts";
import { hashPassword } from "../src/auth/password.ts";
import { PasswordLockout } from "../src/auth/password-lockout.ts";
import { createProductAuth, type CookieJar } from "../src/auth/product-auth.ts";

/**
 * Against drizzle's own query builder (pg-proxy), with the kit's statements answered here, so what is pinned is
 * the SQL a real product runs.
 */

const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  passwordHash: text("password_hash"),
  deactivatedAt: timestamp("deactivated_at"),
});
const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
  expiresAt: timestamp("expires_at").notNull(),
});
type User = typeof users.$inferSelect;

const BASE = "https://app.test";
const PW = "correct horse battery staple";

interface World {
  users: Array<{ id: string; email: string; password_hash: string | null; deactivated_at: Date | null }>;
  sessions: Map<string, { user_id: string; expires_at: Date }>;
  statements: string[];
}

function fakeDb(world: World) {
  return drizzle(async (query, params, method) => {
    world.statements.push(query);
    if (query.startsWith('select "id", "email"')) {
      // findPasswordUser: lower(email) = $1 ORDER BY email = $2 DESC LIMIT $3
      const [lower, exact] = params as [string, string];
      const hit = world.users
        .filter((u) => u.email.toLowerCase() === lower)
        .sort((a, b) => Number(b.email === exact) - Number(a.email === exact));
      return { rows: hit.slice(0, 1).map((u) => [u.id, u.email, u.password_hash, u.deactivated_at]) };
    }
    if (query.startsWith("insert into \"sessions\"")) {
      const [id, userId, , , expiresAt] = params as [string, string, unknown, unknown, string];
      world.sessions.set(id, { user_id: userId, expires_at: new Date(expiresAt) });
      return { rows: [] };
    }
    if (query.startsWith("delete from \"sessions\"")) {
      world.sessions.delete(params[0] as string);
      return { rows: [] };
    }
    if (query.startsWith("select")) {
      // getSessionUser's join.
      const s = world.sessions.get(params[0] as string);
      const u = s && world.users.find((x) => x.id === s.user_id && !x.deactivated_at);
      return { rows: u ? [[u.id, u.email, u.password_hash, u.deactivated_at, s!.expires_at]] : [] };
    }
    void method;
    return { rows: [] };
  });
}

function jar(): CookieJar & { map: Map<string, { value: string; options?: Record<string, unknown> }> } {
  const map = new Map<string, { value: string; options?: Record<string, unknown> }>();
  return {
    map,
    get: (n) => map.get(n),
    set: (n, value, options) => map.set(n, { value, options }),
    delete: (n) => map.delete(n),
  };
}

let HASH = "";
beforeAll(async () => {
  HASH = await hashPassword(PW);
});

function kit(
  opts: {
    users?: World["users"];
    mayUsePassword?: (u: User) => boolean;
    rateLimit?: () => boolean;
    rateLimitRefund?: (ip: string) => void;
    rememberTypedEmail?: (email: string | null) => Promise<void>;
  } = {},
) {
  const world: World = {
    users: opts.users ?? [{ id: "u1", email: "foo@x.com", password_hash: HASH, deactivated_at: null }],
    sessions: new Map(),
    statements: [],
  };
  const cookies = jar();
  const db = fakeDb(world);
  const auth = createProductAuth<User>({
    cookiePrefix: "demo",
    baseUrl: () => BASE,
    defaultLanding: "/home",
    db: () => db,
    sessions: createDbSessionStore({ sessions, users, live: [isNull(users.deactivatedAt)] }),
    users: { table: users, email: users.email },
    cookies: async () => cookies,
    headers: async () => new Headers(),
    redirect: (url: string) => {
      throw new Error(`redirect:${url}`);
    },
    isSameOrigin: (req) => (req.headers.get("origin") ?? BASE) === BASE,
    clientIp: (req) => req.headers.get("x-forwarded-for") ?? undefined,
    rateLimit: opts.rateLimit ?? (() => true),
    rateLimitRefund: opts.rateLimitRefund,
    mayUsePassword: opts.mayUsePassword ?? ((u) => !u.deactivatedAt),
    lockout: new PasswordLockout(),
    rememberTypedEmail: opts.rememberTypedEmail,
    codefoxConfig: () => null,
    codefoxClient: () => null,
    decideAccess: async () => ({ allow: true, mode: "off" }) as never,
    needsSetup: async () => false,
  });
  return { auth, world, cookies };
}

function loginRequest(fields: Record<string, string>, headers: Record<string, string> = {}) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request(`${BASE}/api/auth/login`, { method: "POST", body, headers: { origin: BASE, "x-forwarded-for": "203.0.113.1", ...headers } });
}

describe("the password door", () => {
  it("an address typed in another case signs in to the account an invitation stored lowercase (the Corsac/Pampas bug)", async () => {
    const { auth, cookies, world } = kit();
    const res = await auth.login(loginRequest({ email: "  Foo@X.com ", password: PW }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${BASE}/home`);
    expect(cookies.get("demo_session")?.value).toMatch(/^ses_[A-Za-z0-9_-]{32}$/);
    expect(world.statements.find((s) => s.includes("lower("))).toMatch(/lower\("users"\."email"\) = \$1/);
  });

  it("should two accounts differ only by case, the exact spelling wins", async () => {
    const other = await hashPassword("a different password entirely");
    const { auth, world } = kit({
      users: [
        { id: "lower", email: "foo@x.com", password_hash: other, deactivated_at: null },
        { id: "exact", email: "Foo@x.com", password_hash: HASH, deactivated_at: null },
      ],
    });
    expect((await auth.login(loginRequest({ email: "Foo@x.com", password: PW }))).headers.get("location")).toBe(`${BASE}/home`);
    expect([...world.sessions.values()][0]!.user_id).toBe("exact");
  });

  it("a wrong password goes back to the sign-in screen with the address kept and the password never", async () => {
    const { auth, cookies } = kit();
    const res = await auth.login(loginRequest({ email: "foo@x.com", password: "wrong password here", next: "/deep/link" }));
    const loc = new URL(res.headers.get("location")!);
    expect(res.status).toBe(303);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("error")).toBe("invalid");
    expect(loc.searchParams.get("email")).toBe("foo@x.com");
    expect(loc.searchParams.get("next")).toBe("/deep/link");
    expect(loc.search).not.toContain("wrong");
    expect(cookies.get("demo_session")).toBeUndefined();
  });

  it("a product that keeps the address out of the URL is handed it instead, and told to forget it on success", async () => {
    const remembered: Array<string | null> = [];
    const { auth } = kit({ rememberTypedEmail: async (e) => void remembered.push(e) });
    const loc = new URL((await auth.login(loginRequest({ email: " foo@x.com ", password: "wrong password here" }))).headers.get("location")!);
    expect(loc.searchParams.get("error")).toBe("invalid");
    expect(loc.searchParams.has("email")).toBe(false);
    expect(await auth.login(loginRequest({ email: "foo@x.com", password: PW }))).toHaveProperty("status", 303);
    expect(remembered).toEqual(["foo@x.com", null]);
  });

  it("a switched-off account or an agent reads exactly like a wrong password (no confirmation the address is real)", async () => {
    const { auth } = kit({ mayUsePassword: () => false });
    const loc = new URL((await auth.login(loginRequest({ email: "foo@x.com", password: PW }))).headers.get("location")!);
    expect(loc.searchParams.get("error")).toBe("invalid");
  });

  it("a guesser locked out of one account is refused even with the right password, and the refusal is a page", async () => {
    const { auth } = kit();
    for (let i = 0; i < 5; i++) await auth.login(loginRequest({ email: "foo@x.com", password: `guess number ${i}` }));
    const res = await auth.login(loginRequest({ email: "FOO@x.com", password: PW }));
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("too_many");
    // The real person, from another address, is not locked out by five tries.
    const elsewhere = await auth.login(loginRequest({ email: "foo@x.com", password: PW }, { "x-forwarded-for": "198.51.100.2" }));
    expect(elsewhere.headers.get("location")).toBe(`${BASE}/home`);
  });

  // Argon2 is slow enough that guesses fired together are all in the check at once: the caps must count them as they
  // begin.
  async function errorsOf(responses: Promise<Response>[]): Promise<string[]> {
    return (await Promise.all(responses)).map((r) => new URL(r.headers.get("location")!).searchParams.get("error") ?? "none");
  }

  it("attack: forty simultaneous wrong guesses at one account from one machine reach the password check five times", async () => {
    const { auth } = kit();
    const errors = await errorsOf(
      Array.from({ length: 40 }, (_, i) => auth.login(loginRequest({ email: "foo@x.com", password: `guess number ${i}` }))),
    );
    expect(errors.filter((e) => e === "invalid")).toHaveLength(5);
    expect(errors.filter((e) => e === "too_many")).toHaveLength(35);
  });

  it("attack: forty simultaneous wrong guesses at one account from forty machines reach the password check twenty times", async () => {
    const { auth } = kit();
    const errors = await errorsOf(
      Array.from({ length: 40 }, (_, i) =>
        auth.login(loginRequest({ email: "foo@x.com", password: `guess number ${i}` }, { "x-forwarded-for": `198.51.100.${i + 1}` })),
      ),
    );
    expect(errors.filter((e) => e === "invalid")).toHaveLength(20);
    expect(errors.filter((e) => e === "too_many")).toHaveLength(20);
  });

  it("the per-IP limit answers with the sign-in screen, not a bare 429", async () => {
    const { auth } = kit({ rateLimit: () => false });
    const res = await auth.login(loginRequest({ email: "foo@x.com", password: PW }));
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("too_many");
  });

  it("a correct sign-in gives its attempt back to the per-IP limit, and a wrong one or a switched-off account does not", async () => {
    const refunds: string[] = [];
    const { auth } = kit({ rateLimitRefund: (ip) => refunds.push(ip) });
    await auth.login(loginRequest({ email: "foo@x.com", password: "not the password" }, { "x-forwarded-for": "198.51.100.7" }));
    expect(refunds).toEqual([]);
    await auth.login(loginRequest({ email: "foo@x.com", password: PW }, { "x-forwarded-for": "198.51.100.7" }));
    expect(refunds).toEqual(["198.51.100.7"]);
    const off = kit({ mayUsePassword: () => false, rateLimitRefund: (ip) => refunds.push(ip) });
    await off.auth.login(loginRequest({ email: "foo@x.com", password: PW }, { "x-forwarded-for": "198.51.100.8" }));
    expect(refunds).toEqual(["198.51.100.7"]);
  });

  it("a cross-origin form post is login-CSRF and is refused before anything is read", async () => {
    const { auth, world } = kit();
    const res = await auth.login(loginRequest({ email: "foo@x.com", password: PW }, { origin: "https://evil.test" }));
    expect(res.status).toBe(403);
    expect(world.statements).toEqual([]);
  });

  it("a hostile next is dropped, never an open redirect", async () => {
    const { auth } = kit();
    const res = await auth.login(loginRequest({ email: "foo@x.com", password: PW, next: "//evil.test/x" }));
    expect(res.headers.get("location")).toBe(`${BASE}/home`);
  });
});

describe("sessions and guards", () => {
  it("the row id is the token's bare sha256 (what every product already stored), and logout deletes it", async () => {
    const { auth, cookies, world } = kit();
    await auth.login(loginRequest({ email: "foo@x.com", password: PW }));
    const token = cookies.get("demo_session")!.value;
    expect(world.sessions.has(createHash("sha256").update(token).digest("hex"))).toBe(true);
    expect((await auth.currentUser())?.id).toBe("u1");
    const out = await auth.logout(new Request(`${BASE}/api/auth/logout`, { method: "POST", headers: { origin: BASE } }));
    // `signed_out`: the sign-in page must not start a sign-in by itself right after a sign-out (suite-signout.test.ts).
    expect(out.headers.get("location")).toBe(`${BASE}/login?signed_out=1`);
    expect(world.sessions.size).toBe(0);
    expect(cookies.map.get("demo_session")?.options?.maxAge).toBe(0);
  });

  it("the live predicate runs on every request: switching an account off kills its open sessions", async () => {
    const { auth, world } = kit();
    await auth.login(loginRequest({ email: "foo@x.com", password: PW }));
    world.users[0]!.deactivated_at = new Date();
    expect(await auth.currentUser()).toBeNull();
    expect(world.statements.some((s) => /"deactivated_at" is null/.test(s))).toBe(true);
  });

  it("the session route answers 200 while the cookie holds and 401 with the signed-out page once it does not", async () => {
    const { auth } = kit();
    const out = await auth.sessionState();
    expect(out.status).toBe(401);
    expect(out.headers.get("cache-control")).toBe("no-store");
    expect(await out.json()).toEqual({ signedIn: false, signIn: "/login?signed_out=1" });
    await auth.login(loginRequest({ email: "foo@x.com", password: PW }));
    const held = await auth.sessionState();
    expect(held.status).toBe(200);
    expect(await held.json()).toEqual({ signedIn: true });
  });

  it("the API guard answers the suite's codes", async () => {
    const { auth } = kit();
    const res = (await auth.apiUser()) as Response;
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ code: "unauthorized" });
  });

  it("the page guard sends a stranger to sign in with where they were headed", async () => {
    const { auth } = kit();
    await expect(auth.pageUser("/forms/abc")).rejects.toThrow("redirect:/login?next=%2Fforms%2Fabc");
  });

  it("an unconfigured Codefox start fails closed on the sign-in screen", async () => {
    const { auth } = kit();
    const res = await auth.codefoxStart(new Request(`${BASE}/api/auth/codefox/start`));
    expect(res.headers.get("location")).toBe(`${BASE}/login?error=not_configured`);
  });
});
