import { beforeEach, describe, expect, it, vi } from "vitest";

/** Settings > Updates at its HTTP boundary: who may ask, and that an unconfigured sidecar is never called. */
const mocks = vi.hoisted(() => ({
  requireApiUser: vi.fn(),
  sidecarCheck: vi.fn(),
  updaterConfigured: vi.fn(),
  updaterStatus: vi.fn(),
  requestUpdate: vi.fn(),
}));

vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser: mocks.requireApiUser }));
vi.mock("@codefox/shared/updates/registry-check.ts", () => ({ sidecarCheck: mocks.sidecarCheck }));
vi.mock("@codefox/shared/updates/updater-client.ts", async (orig) => ({
  ...(await orig<object>()),
  updaterConfigured: mocks.updaterConfigured,
  updaterStatus: mocks.updaterStatus,
  requestUpdate: mocks.requestUpdate,
}));

const { GET, POST } = await import("./route");

const unauthorized = () => Response.json({ code: "unauthorized" }, { status: 401 });
const admin = { id: "u1", role: "admin" };
const member = { id: "u2", role: "member" };
const TAG = "a".repeat(40);
const post = (body: unknown) =>
  POST(new Request("http://pampas.test/api/settings/updates", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.updaterConfigured.mockReturnValue(false);
});

describe("GET /api/settings/updates", () => {
  it("passes the 401 through when nobody is signed in", async () => {
    mocks.requireApiUser.mockResolvedValue(unauthorized());
    expect((await GET()).status).toBe(401);
  });

  it("403s a member", async () => {
    mocks.requireApiUser.mockResolvedValue(member);
    expect((await GET()).status).toBe(403);
  });

  it("answers a manager with the check and no journal when the sidecar is not configured", async () => {
    mocks.requireApiUser.mockResolvedValue(admin);
    mocks.sidecarCheck.mockResolvedValue({ state: "current", running: TAG, latest: TAG, checkedAt: "t" });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.check.state).toBe("current");
    expect(body.updater).toEqual({ configured: false, journal: null });
    expect(mocks.updaterStatus).not.toHaveBeenCalled();
  });
});

describe("POST /api/settings/updates", () => {
  it("401s with no session and 403s a member, never reaching the sidecar", async () => {
    mocks.requireApiUser.mockResolvedValue(unauthorized());
    expect((await post({ tag: TAG })).status).toBe(401);
    mocks.requireApiUser.mockResolvedValue(member);
    expect((await post({ tag: TAG })).status).toBe(403);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("409s for a manager when one-click update is not enabled", async () => {
    mocks.requireApiUser.mockResolvedValue(admin);
    expect((await post({ tag: TAG })).status).toBe(409);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("202s and requests the update when the tag is the offered one", async () => {
    mocks.requireApiUser.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: "b".repeat(40), latest: TAG, checkedAt: "t" });
    mocks.requestUpdate.mockResolvedValue({ ok: true });
    expect((await post({ tag: TAG })).status).toBe(202);
    expect(mocks.requestUpdate).toHaveBeenCalledWith(expect.objectContaining({ appId: "pampas-updater" }), TAG);
  });
});
