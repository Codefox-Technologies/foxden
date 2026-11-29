import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as googleCallback } from "@/app/api/auth/google/callback/route";
import { GET as googleStart } from "@/app/api/auth/google/start/route";
import { GET as microsoftCallback } from "@/app/api/auth/microsoft/callback/route";
import { GET as microsoftStart } from "@/app/api/auth/microsoft/start/route";
import { ENTRA_OAUTH_COOKIE, GOOGLE_OAUTH_COOKIE, SSO_RETURN_COOKIE } from "@/lib/auth/codefox";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { seedOrg, type Org } from "@/lib/test/shell-factories";

/**
 * The direct doors keep `?next=` as the Codefox and password doors do (`safeReturnPath` at every hop),
 * so an OAuth consent page or a deep link resumes after signing in with Google or Microsoft. The
 * providers' halves are stubbed; the routes, the cookies they set and read, and the sign-in are real.
 */

const saved = vi.hoisted(() => {
  const keys = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET", "ENTRA_ALLOWED_TENANTS", "CODEFOX_AUTH_ISSUER"];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  delete process.env.CODEFOX_AUTH_ISSUER;
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: "google-client",
    GOOGLE_CLIENT_SECRET: "google-secret",
    ENTRA_CLIENT_ID: "entra-client",
    ENTRA_CLIENT_SECRET: "entra-secret",
    ENTRA_ALLOWED_TENANTS: "tenant-1",
  });
  return before;
});

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => (value ? jar.set(name, value) : jar.delete(name)),
    delete: (name: string) => jar.delete(name),
  }),
}));

// What each provider would say: who signed in. Everything else in the routes runs as written.
const who = vi.hoisted(() => ({ email: "" }));
vi.mock("@codefox/shared/auth/google-callback.ts", () => ({
  verifyGoogleCallback: async () => ({ ok: true, identity: {}, email: who.email, name: "Signed In" }),
}));
vi.mock("@codefox/shared/auth/entra.ts", async (actual) => ({
  ...(await actual<typeof import("@codefox/shared/auth/entra.ts")>()),
  exchangeEntraCode: async () => ({ ok: true, claims: {} }),
  evaluateEntraIdentity: () => ({ ok: true, email: who.email, name: "Signed In", tenantId: "tenant-1", subject: "s" }),
}));

let org: Org;
beforeAll(async () => {
  org = await seedOrg();
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const CONSENT = "/oauth/authorize?client_id=c&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&state=s";

const doors = [
  { name: "Google", start: googleStart, callback: googleCallback, state: GOOGLE_OAUTH_COOKIE },
  { name: "Microsoft", start: microsoftStart, callback: microsoftCallback, state: ENTRA_OAUTH_COOKIE },
];

describe.each(doors)("the $name door", ({ name, start, callback, state }) => {
  async function signIn(next: string | null): Promise<string> {
    jar.clear();
    who.email = `${name.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}@${org.domain}`;
    const begin = await start(new Request(`http://library.test/api/auth/start${next === null ? "" : `?next=${encodeURIComponent(next)}`}`));
    expect(begin.status).toBe(303);
    expect(jar.has(state)).toBe(true);
    const params = new URLSearchParams({ state: "s", code: "c" });
    // Microsoft checks the state itself before the exchange: answer with the one its start stored.
    if (name === "Microsoft") params.set("state", (JSON.parse(jar.get(state)!) as { state: string }).state);
    const back = await callback(new Request(`http://library.test/api/auth/callback?${params}`));
    expect(jar.has(SESSION_COOKIE)).toBe(true);
    expect(jar.has(SSO_RETURN_COOKIE)).toBe(false);
    return new URL(back.headers.get("location")!).pathname + new URL(back.headers.get("location")!).search;
  }

  it("returns to the page sign-in was asked from", async () => {
    expect(await signIn(CONSENT)).toBe(CONSENT);
  });

  it("goes home when nothing, or something off this origin, was asked for", async () => {
    expect(await signIn(null)).toBe("/");
    expect(await signIn("https://evil.example/")).toBe("/");
    expect(await signIn("//evil.example/x")).toBe("/");
  });
});
