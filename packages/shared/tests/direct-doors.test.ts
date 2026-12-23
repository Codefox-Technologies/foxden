import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDirectDoors, directDoorRoute, type DirectDoorsOptions } from "../src/auth/direct-doors.ts";

/** The direct Google and Microsoft doors, against a fake token endpoint. */

const BASE = "https://app.test/sign";
const TENANT = "11111111-1111-1111-1111-111111111111";
type User = { id: string; off?: boolean };

let jar: Map<string, string>;
let sessions: string[];
let provisioned: string[];
let open: boolean;
let claims: Record<string, unknown>;

const doors = (over: Partial<DirectDoorsOptions<User>> = {}) =>
  createDirectDoors<User>({
    baseUrl: () => BASE,
    cookies: async () => ({
      get: (name) => (jar.has(name) ? { value: jar.get(name)! } : undefined),
      set: (name, value) => (value ? jar.set(name, value) : jar.delete(name)),
      delete: (name) => jar.delete(name),
    }),
    cookieNames: { google: "g", entra: "e", returnTo: "r" },
    doors: () => ({ google: open, entra: open }),
    google: () => ({ clientId: "client", clientSecret: "0123456789abcdef", redirectUri: `${BASE}/api/auth/google/callback` }),
    entra: () => ({ clientId: "client", clientSecret: "0123456789abcdef", redirectUri: `${BASE}/api/auth/microsoft/callback`, allowedTenants: [] }),
    allowedDomains: () => ["acme.test"],
    provision: async ({ email }) => {
      provisioned.push(email);
      return email.startsWith("off@") ? { id: "usr_off", off: true } : email.startsWith("early@") ? { refuse: "setup_required" } : { id: "usr_1" };
    },
    closed: (user) => (user.off ? "refused" : null),
    startSession: async (user) => void sessions.push(user.id),
    landing: "/home",
    ...over,
  });

/** Goes out through the start and comes back with what the provider would send. */
async function signIn(provider: "google" | "microsoft", who: string, kit = doors(), next = "") {
  const go = (step: string, query = "") =>
    directDoorRoute(kit, new Request(`https://app.test/api/auth/${provider}/${step}${query}`), { params: Promise.resolve({ provider, step }) });
  const away = new URL((await go("start", next)).headers.get("location")!);
  claims = {
    aud: "client",
    exp: Date.now() / 1000 + 600,
    nonce: away.searchParams.get("nonce"),
    sub: "sub",
    email: who,
    ...(provider === "google"
      ? { iss: "https://accounts.google.com", email_verified: true }
      : { iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, tid: TENANT, xms_edov: true, preferred_username: who }),
  };
  return { back: () => go("callback", `?code=c&state=${away.searchParams.get("state")}`), go, away };
}
const at = (res: Response) => res.headers.get("location")!.replace(BASE, "");

beforeEach(() => {
  jar = new Map();
  sessions = [];
  provisioned = [];
  open = true;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => Response.json({ id_token: `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s` }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["google", "microsoft"] as const)("the direct %s door", (provider) => {
  it("signs a person of a listed domain in, once", async () => {
    const { back } = await signIn(provider, "ada@acme.test");
    expect(at(await back())).toBe("/home");
    expect(sessions).toEqual(["usr_1"]);
    // The cookie was spent: the same return, replayed, opens nothing.
    expect(at(await back())).toBe("/login?error=failed");
    expect(sessions).toHaveLength(1);
  });

  it("a dark door is shut at both ends: a hand-made state cookie does not get past Admin", async () => {
    const { back, go } = await signIn(provider, "ada@acme.test");
    open = false;
    expect(at(await back())).toBe("/login?error=not_configured");
    expect(at(await go("start"))).toBe("/login?error=not_configured");
    expect(sessions).toEqual([]);
  });

  it("login CSRF: a return whose state is not this browser's is refused before the code is spent", async () => {
    const { go } = await signIn(provider, "ada@acme.test");
    expect(at(await go("callback", "?code=c&state=someone-elses"))).toBe("/login?error=failed");
    expect(provisioned).toEqual([]);
  });

  it("a stranger's domain never reaches provisioning", async () => {
    expect(at(await (await signIn(provider, "eve@elsewhere.test")).back())).toBe("/login?error=refused");
    expect(provisioned).toEqual([]);
  });

  it("a switched-off account and a refusal of provisioning get no session", async () => {
    expect(at(await (await signIn(provider, "off@acme.test")).back())).toBe("/login?error=refused");
    expect(at(await (await signIn(provider, "early@acme.test")).back())).toBe("/login?error=setup_required");
    expect(sessions).toEqual([]);
  });

  it("goes back to the page asked for, and never to another site", async () => {
    expect(at(await (await signIn(provider, "ada@acme.test", doors(), "?next=/docs/1")).back())).toBe("/docs/1");
    expect(at(await (await signIn(provider, "ada@acme.test", doors(), "?next=//evil.test")).back())).toBe("/home");
  });
});

it("a word that is no door is a 404", async () => {
  expect((await (await signIn("google", "ada@acme.test")).go("constructor")).status).toBe(404);
});
