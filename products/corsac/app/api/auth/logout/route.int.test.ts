import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Redirects must derive from BASE_URL, never from req.url: behind the host
 * nginx, Next 16 reconstructs req.url from its own listen origin
 * (localhost:3000), so a req.url-based redirect bounces a real browser off
 * sign.codefox.ai entirely (observed in prod: setup's 303 sent
 * the founder to https://localhost:3000). The Google callback got this right
 * from day one; these tests pin the same rule for the password paths.
 */
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
  }),
}));

// BASE_URL is set to a distinctive public origin; the route must emit it.
// (Logout no longer takes the Request at all — the type signature is the
// second lock on this door.)
const PUBLIC = "https://sign.example.test";

beforeEach(() => {
  jar.clear();
  vi.resetModules(); // env() caches on first read
  process.env.DATABASE_URL ??= "postgres://x/y";
  process.env.APP_SECRET = "a".repeat(32);
  process.env.BASE_URL = PUBLIC;
  process.env.ORG_NAME = "Codefox";
  process.env.EMAIL_BACKEND = "none";
});

describe("password-path redirects derive from BASE_URL", () => {
  it("logout redirects to BASE_URL/login, never a request-derived origin", async () => {
    const { POST } = await import("./route");
    const res = await POST(new Request(`${PUBLIC}/api/auth/logout`, { method: "POST" }));
    expect(res.status).toBe(303);
    // `signed_out`: the sign-in page must not start a Codefox sign-in by itself straight after a sign-out.
    expect(res.headers.get("location")).toBe(`${PUBLIC}/login?signed_out=1`);
  });
});
