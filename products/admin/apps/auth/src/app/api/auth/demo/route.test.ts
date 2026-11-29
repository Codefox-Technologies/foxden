import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `POST /api/auth/demo`, the playground's "Enter the demo": off (404) unless ADMIN_DEMO_SIGNIN_EMAIL is
 * set; then a same-origin post signs in that one active person and nobody else, and returns to a
 * same-origin path only.
 */

const ORIGIN = "https://admin.playground.example";
const DEMO = "demo@example.com";

const state = vi.hoisted(() => ({
  door: "demo@example.com" as string | undefined,
  identity: null as null | { id: string; kind: string; status: string; orgId: string },
  orgStatus: "active",
  orgKind: "home",
}));

vi.mock("@/config/env", () => ({
  env: () => ({
    APP_ORIGIN: "https://admin.playground.example",
    ADMIN_DEMO_SIGNIN_EMAIL: state.door,
    ADMIN_PLAYGROUND: "on",
    ADMIN_DEMO_PERSONAS: "ruth@example.com=Account manager",
  }),
}));
// Signing in stamps the demo person's last sign-in (#3339): the one write the door makes.
vi.mock("@/db/client", () => ({ db: { update: () => ({ set: () => ({ where: async () => undefined }) }) } }));
const findByEmail = vi.fn(async (_db: unknown, _email: string) => state.identity);
vi.mock("@/modules/identities/service", () => ({ findByEmail: (db: unknown, email: string) => findByEmail(db, email) }));
vi.mock("@/modules/orgs/service", () => ({ getOrg: async () => ({ id: "org_1", kind: state.orgKind, status: state.orgStatus }) }));
const createSession = vi.fn(async (..._args: unknown[]) => "session-token");
vi.mock("@/modules/sessions/service", () => ({ createSession: (...args: unknown[]) => createSession(...args) }));
const setSessionCookie = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@/lib/session", () => ({ setSessionCookie: (...args: unknown[]) => setSessionCookie(...args) }));
vi.mock("@/lib/app-url", () => ({ appUrl: (path: string) => new URL(path, "https://admin.playground.example") }));

const route = await import("./route");

let caller = 0;
function post({ origin = ORIGIN, next, as }: { origin?: string | null; next?: string; as?: string } = {}) {
  const body = new URLSearchParams();
  if (next) body.set("next", next);
  if (as) body.set("as", as);
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    "x-forwarded-for": `198.51.100.${++caller}`,
  };
  if (origin) headers.origin = origin;
  return route.POST(new Request(`${ORIGIN}/api/auth/demo`, { method: "POST", headers, body }));
}

beforeEach(() => {
  state.door = DEMO;
  state.identity = { id: "idn_demo", kind: "person", status: "active", orgId: "org_1" };
  state.orgStatus = "active";
  state.orgKind = "home";
  findByEmail.mockClear();
  createSession.mockClear();
  setSessionCookie.mockClear();
});

describe("POST /api/auth/demo", () => {
  it("is not there while the door is off", async () => {
    state.door = undefined;
    const res = await post();
    expect(res.status).toBe(404);
    expect(createSession).not.toHaveBeenCalled();
  });

  it("signs in the demo person, by the configured address only", async () => {
    const res = await post({ next: "/api/oidc/authorize?client_id=fennec" });
    expect(findByEmail).toHaveBeenCalledWith(expect.anything(), DEMO);
    expect(createSession).toHaveBeenCalledWith(expect.anything(), "idn_demo", expect.anything());
    expect(setSessionCookie).toHaveBeenCalledWith("session-token");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/api/oidc/authorize?client_id=fennec`);
  });

  it("signs in a listed persona, and lands them in a product, not the console", async () => {
    process.env.CODEFOX_APEX = "";
    process.env.FENNEC_ORIGIN = "https://crm.playground.example";
    const res = await post({ as: "Ruth@Example.com" });
    expect(findByEmail).toHaveBeenCalledWith(expect.anything(), "ruth@example.com");
    expect(createSession).toHaveBeenCalled();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("crm.playground.example");
  });

  it("signs in nobody an unlisted `as` names: it is the demo person instead", async () => {
    await post({ as: "owner-of-something@example.com" });
    expect(findByEmail).toHaveBeenCalledWith(expect.anything(), DEMO);
    expect(findByEmail).not.toHaveBeenCalledWith(expect.anything(), "owner-of-something@example.com");
  });

  it("never returns to another site", async () => {
    const res = await post({ next: "https://evil.example/steal" });
    expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
  });

  it("refuses a post from another site, or with no Origin", async () => {
    for (const origin of ["https://evil.example", null]) {
      const res = await post({ origin });
      expect(res.headers.get("location")).toBe(`${ORIGIN}/signin`);
    }
    expect(createSession).not.toHaveBeenCalled();
  });

  it("signs in nobody who is not an active person in an active organization", async () => {
    for (const setup of [
      () => (state.identity = null),
      () => (state.identity = { id: "idn_a", kind: "agent", status: "active", orgId: "org_1" }),
      () => (state.identity = { id: "idn_s", kind: "person", status: "suspended", orgId: "org_1" }),
      () => (state.orgStatus = "suspended"),
      () => (state.orgKind = "client"),
    ]) {
      state.identity = { id: "idn_demo", kind: "person", status: "active", orgId: "org_1" };
      state.orgStatus = "active";
      state.orgKind = "home";
      setup();
      const res = await post();
      expect(res.headers.get("location")).toBe(`${ORIGIN}/signin?error=demo_not_ready`);
    }
    expect(createSession).not.toHaveBeenCalled();
  });
});
