import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /api/connect: the notetaker's full status (its account emails, which accounts keep a 2FA key) is a manager's.
 * A member gets only whether each account is signed in, which New meeting and a refused Meet call need.
 */

const mocks = vi.hoisted(() => ({ ctx: null as null | { role: "admin" | "member"; orgId: string; userId: string } }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: async () => mocks.ctx }));
vi.mock("@/lib/playground-limits", () => ({ installWideRefusal: () => null }));
vi.mock("@/lib/bot/fleet", () => ({ primaryBotServiceUrl: () => "http://bot:8080" }));
vi.mock("@/lib/deployment", () => ({ botServiceSecret: () => "s" }));
vi.mock("@/lib/bot-operator", () => ({ botOperatorRefusal: () => null }));
vi.mock("@/lib/members", () => ({ listMembers: async () => [] }));
vi.mock("@/lib/app-config-core", () => ({ configValueIssue: () => null }));

const { GET } = await import("@/app/api/connect/route");

const FULL = {
  active: false,
  connected: true,
  zoomConnected: false,
  teamsConnected: true,
  emails: { google: "notetaker@acme.test", teams: "bot@acme.onmicrosoft.com" },
  totp: { google: true },
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(FULL), { status: 200 })));
});

describe("GET /api/connect", () => {
  it("gives a member whether each account is signed in, and nothing else", async () => {
    mocks.ctx = { role: "member", orgId: "org_a", userId: "u_m" };
    const r = await GET();
    expect(r.status).toBe(403);
    const body = await r.json();
    expect(body).toEqual({
      code: "managers_only",
      error: "Only a manager can connect the notetaker.",
      connected: true,
      zoomConnected: false,
      teamsConnected: true,
    });
    expect(JSON.stringify(body)).not.toContain("acme");
  });

  it("gives a manager the whole status", async () => {
    mocks.ctx = { role: "admin", orgId: "org_a", userId: "u_a" };
    const r = await GET();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(FULL);
  });

  it("refuses a signed-out caller", async () => {
    mocks.ctx = null;
    expect((await GET()).status).toBe(401);
  });
});
