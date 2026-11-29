import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Admin > Updates at its HTTP boundary. The answers are the suite's (`packages/shared/src/updates/status.ts`, tested
 * there); what is Cape's is who may ask: no session is 401, anyone but an admin 403 (`requireRole`, which also refuses
 * a cross-origin write). The sidecar client is mocked, so nothing here reaches a network.
 */

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  sidecarCheck: vi.fn(),
  updaterConfigured: vi.fn(),
  updaterStatus: vi.fn(),
  requestUpdate: vi.fn(),
}));

vi.mock("@/lib/admin/http", () => ({
  requireRole: mocks.requireRole,
  json: (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } }),
}));
vi.mock("@codefox/shared/updates/registry-check.ts", () => ({ sidecarCheck: mocks.sidecarCheck }));
vi.mock("@codefox/shared/updates/updater-client.ts", async original => ({
  ...(await original<typeof import("@codefox/shared/updates/updater-client.ts")>()),
  updaterConfigured: mocks.updaterConfigured,
  updaterStatus: mocks.updaterStatus,
  requestUpdate: mocks.requestUpdate,
}));

const { GET, POST } = await import("./route");
const { UPDATER } = await import("@/lib/updater");

const admin = { id: "usr_1", role: "admin" };
const TAG_A = "a".repeat(40);
const TAG_B = "b".repeat(40);
const get = () => GET(new Request("http://app.test/api/admin/updates"));
const post = (body: unknown) => POST(new Request("http://app.test/api/admin/updates", { method: "POST", body: JSON.stringify(body) }));
const signedOut = () => Response.json({ code: "unauthorized" }, { status: 401 });
const notAdmin = () => Response.json({ code: "forbidden" }, { status: 403 });

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.requireRole.mockResolvedValue(admin);
  mocks.updaterConfigured.mockReturnValue(false);
});

describe("the sidecar this route talks to", () => {
  it("is the updater service of docker-compose.deploy.yml", () => {
    expect(UPDATER).toEqual({ appId: "cape-updater" });
  });
});

describe("GET /api/admin/updates", () => {
  it("asks for a manager, and is 401 without a session and 403 for anyone else", async () => {
    mocks.requireRole.mockResolvedValueOnce(signedOut());
    expect((await get()).status).toBe(401);
    mocks.requireRole.mockResolvedValueOnce(notAdmin());
    expect((await get()).status).toBe(403);
    expect(mocks.requireRole).toHaveBeenCalledWith(expect.any(Request), "admin");
    expect(mocks.sidecarCheck).not.toHaveBeenCalled();
  });

  it("answers the suite's status, and never polls a sidecar that is not paired", async () => {
    mocks.sidecarCheck.mockResolvedValue({ state: "none", running: TAG_A });
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.check).toEqual({ state: "none", running: TAG_A });
    expect(body.updater).toEqual({ configured: false, journal: null });
    expect(body.autoEditable).toBe(false);
    expect(body).toHaveProperty("stamp");
    expect(mocks.updaterStatus).not.toHaveBeenCalled();
    expect(mocks.sidecarCheck).toHaveBeenCalledWith(UPDATER);
  });

  it("keeps the check when the paired sidecar is down", async () => {
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.updaterStatus.mockResolvedValue(null);
    const body = await (await get()).json();
    expect(body.check.state).toBe("available");
    expect(body.updater).toEqual({ configured: true, journal: null });
    expect(mocks.updaterStatus).toHaveBeenCalledWith(UPDATER);
  });
});

describe("POST /api/admin/updates", () => {
  it("asks for a manager on a write (same origin), and acts on neither a 401 nor a 403", async () => {
    mocks.requireRole.mockResolvedValueOnce(signedOut());
    expect((await post({ tag: TAG_B })).status).toBe(401);
    mocks.requireRole.mockResolvedValueOnce(notAdmin());
    expect((await post({ tag: TAG_B })).status).toBe(403);
    expect(mocks.requireRole).toHaveBeenCalledWith(expect.any(Request), "admin", true);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("is 409 while no sidecar is paired and 400 for a tag that is not a commit", async () => {
    const unpaired = await post({ tag: TAG_B });
    expect(unpaired.status).toBe(409);
    expect((await unpaired.json()).error).toBe("One-click update is not enabled on this install.");
    mocks.updaterConfigured.mockReturnValue(true);
    expect((await post({ tag: "latest" })).status).toBe(400);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("is 409 when the tag is not the release the check offers", async () => {
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    expect((await post({ tag: "c".repeat(40) })).status).toBe(409);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("asks the sidecar once for the offered tag and answers 202", async () => {
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.requestUpdate.mockResolvedValue({ ok: true });
    const res = await post({ tag: TAG_B });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.requestUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.requestUpdate).toHaveBeenCalledWith(UPDATER, TAG_B);
  });

  it("passes the sidecar's own sentence through as 502", async () => {
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.requestUpdate.mockResolvedValue({ ok: false, error: "An update is already running." });
    const res = await post({ tag: TAG_B });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("An update is already running.");
  });
});
