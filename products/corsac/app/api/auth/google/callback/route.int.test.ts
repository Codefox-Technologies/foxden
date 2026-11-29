import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
  }),
}));

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** A Google ID token as the code flow receives it: the signature is not
 *  verified (see the note on exchangeGoogleCode), the claims are. */
const idToken = (over: Record<string, unknown> = {}) =>
  `${b64({ alg: "RS256" })}.${b64({
    iss: "https://accounts.google.com",
    aud: "test-client",
    sub: "google-sub-1",
    exp: Math.floor(Date.now() / 1000) + 300,
    email: "sso.user@codefox.ai",
    email_verified: true,
    name: "SSO User",
    hd: "codefox.ai",
    nonce: "test-nonce",
    ...over,
  })}.sig`;

/** Google's token endpoint, stubbed. `over` rewrites the ID token's claims —
 *  the unverified-address, wrong-domain and replayed-nonce scenarios. */
function stubGoogle(over: Record<string, unknown> = {}) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    if (String(input).startsWith("https://oauth2.googleapis.com/token"))
      return new Response(JSON.stringify({ id_token: idToken(over) }), {
        headers: { "content-type": "application/json" },
      });
    throw new Error(`unexpected fetch: ${String(input)}`);
  });
}

async function callback(params: string) {
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-secret";
  process.env.ALLOWED_EMAIL_DOMAINS = "codefox.ai";
  vi.resetModules(); // env() caches on first read
  const { GET } = await import("./route");
  return GET(new Request(`http://localhost:3000/api/auth/google/callback?${params}`));
}

// Addresses unique to this file: the integration suite shares one scratch
// database, so an unscoped query would see every other file's rows.
const SSO_EMAIL = "sso.user@codefox.ai";
const OUTSIDER_EMAIL = "a@example.com";
const EMAILS = [SSO_EMAIL, OUTSIDER_EMAIL];

const clearUsers = () => db.delete(users).where(inArray(sql`lower(${users.email})`, EMAILS));

/** The row this flow provisions, or null. Sessions cascade with it. */
async function ssoUser() {
  const [row] = await db.select().from(users).where(sql`lower(${users.email}) = ${SSO_EMAIL}`);
  return row ?? null;
}

// Past first boot throughout: before it only SEED_OWNER_EMAIL gets in
// (`lib/auth/first-owner.int.test.ts`). An admin of this file's own makes sure
// of it whatever ran before.
const ADMIN_EMAIL = "google-callback-suite-admin@codefox.ai";
beforeAll(async () => {
  await db.insert(users).values({ id: newId("usr"), email: ADMIN_EMAIL, name: "Admin", role: "admin" });
});

beforeEach(async () => {
  jar.clear();
  jar.set("corsac_oauth", JSON.stringify({ state: "test-state", nonce: "test-nonce" }));
  stubGoogle();
  await clearUsers();
});

afterAll(async () => {
  // Leave `users` the way we found it: the auth suite bootstraps first-boot
  // against an empty table, and file order is sequencer-dependent.
  await clearUsers();
  await db.delete(users).where(eq(users.email, ADMIN_EMAIL));
  vi.unstubAllGlobals();
});

describe("GET /api/auth/google/callback", () => {
  it("signs in: provisions the member, mints the session, burns the oauth cookie", async () => {
    const res = await callback("code=abc&state=test-state");

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost:3000/documents");

    const user = await ssoUser();
    expect(user).not.toBeNull();
    expect(user!.role).toBe("member");
    expect(user!.passwordHash).toBeNull(); // SSO accounts have no local password
    expect(await db.select().from(sessions).where(eq(sessions.userId, user!.id))).toHaveLength(1);
    expect(jar.get("corsac_session")).toMatch(/^ses_/);
    expect(jar.has("corsac_oauth")).toBe(false);
    // CODEFOX_AUTH_ORIGIN is unset here, so reportIdentityLink no-ops and never
    // reaches the stub's "unexpected fetch" throw — the link report is optional.
  });

  it("refuses a state that does not match the cookie, and burns the cookie anyway", async () => {
    const res = await callback("code=abc&state=wrong");

    expect(res.headers.get("location")).toBe("http://localhost:3000/login?error=failed");
    expect(await ssoUser()).toBeNull();
    // A state that survives its callback can be replayed into a second one.
    expect(jar.has("corsac_oauth")).toBe(false);
  });

  it("refuses a callback with no cookie at all — unverifiable is not 'no state required'", async () => {
    jar.clear();

    const res = await callback("code=abc&state=test-state");

    expect(res.headers.get("location")).toBe("http://localhost:3000/login?error=failed");
    expect(await ssoUser()).toBeNull();
  });

  it("reports cancellation as cancelled, not as a failure", async () => {
    const res = await callback("error=access_denied&state=test-state");

    expect(res.headers.get("location")).toBe("http://localhost:3000/login?error=cancelled");
    expect(await ssoUser()).toBeNull();
  });

  it("refuses an unverified address", async () => {
    stubGoogle({ email_verified: false });

    const res = await callback("code=abc&state=test-state");

    expect(res.headers.get("location")).toBe("http://localhost:3000/login?error=refused");
    expect(await ssoUser()).toBeNull();
  });

  it("refuses a domain outside the allowlist", async () => {
    stubGoogle({ email: "a@example.com", hd: "example.com" });

    const res = await callback("code=abc&state=test-state");

    expect(res.headers.get("location")).toBe("http://localhost:3000/login?error=refused");
    const [outsider] = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${OUTSIDER_EMAIL}`);
    expect(outsider).toBeUndefined();
  });

  it("refuses a replayed id_token — the nonce is not the one this attempt started with", async () => {
    stubGoogle({ nonce: "other" });

    const res = await callback("code=abc&state=test-state");

    expect(res.headers.get("location")).toBe("http://localhost:3000/login?error=failed");
    expect(await ssoUser()).toBeNull();
  });

  it("signs the same person in twice without a second account", async () => {
    await callback("code=abc&state=test-state");
    // The first callback burned the cookie; a second sign-in starts a new flow.
    jar.set("corsac_oauth", JSON.stringify({ state: "test-state", nonce: "test-nonce" }));
    await callback("code=def&state=test-state");

    const rows = await db.select().from(users).where(sql`lower(${users.email}) = ${SSO_EMAIL}`);
    expect(rows).toHaveLength(1);
    expect(await db.select().from(sessions).where(eq(sessions.userId, rows[0]!.id))).toHaveLength(2);
  });
});
