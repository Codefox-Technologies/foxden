import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * `/api/auth/session` has two readers in Arctic: Auth.js's `useSession()`, which needs the signed-in person (the
 * meeting page's owner controls compare `user.id` with the meeting's owner), and the rail's `SessionWatch`, which
 * needs a 401 naming the sign-in page once the session is gone.
 */

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  handlersGet: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/auth", () => ({ handlers: { GET: mocks.handlersGet, POST: vi.fn() } }));

const { GET } = await import("@/app/api/auth/session/route");

const request = () => new NextRequest("https://arctic.test/api/auth/session");

describe("GET /api/auth/session", () => {
  beforeEach(() => {
    mocks.getSessionCtx.mockReset();
    mocks.handlersGet.mockReset();
  });

  it("answers a signed-in browser with Auth.js's own session, so useSession() has the person's id", async () => {
    mocks.getSessionCtx.mockResolvedValue({ userId: "u_1", orgId: "o_1", role: "member", email: "a@codefox.test" });
    const session = { user: { id: "u_1", orgId: "o_1", role: "member", email: "a@codefox.test" }, expires: "2026-12-27T00:00:00.000Z" };
    mocks.handlersGet.mockResolvedValue(Response.json(session));

    const res = await GET(request());

    expect(mocks.handlersGet).toHaveBeenCalledOnce();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(session);
  });

  it("answers a signed-out browser with the 401 SessionWatch follows, without asking Auth.js", async () => {
    mocks.getSessionCtx.mockResolvedValue(null);

    const res = await GET(request());

    expect(mocks.handlersGet).not.toHaveBeenCalled();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ signedIn: false, signIn: "/signin?signed_out=1" });
  });
});
