import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings > Updates at its HTTP boundary. The answers are the suite's (`packages/shared/src/updates/status.ts`,
 * tested there); what is Culpeo's is who may ask: no session is 401, a member is 403, and POST also wants the
 * instance's own origin. The sidecar client is mocked, so nothing here reaches a network.
 */

const mocks = vi.hoisted(() => ({
  requireStaffAdmin: vi.fn(),
  requireSameOrigin: vi.fn(),
  sidecarCheck: vi.fn(),
  updaterConfigured: vi.fn(),
  updaterStatus: vi.fn(),
  requestUpdate: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ getDatabase: () => ({}) }));
vi.mock("@/lib/http/auth", () => ({ requireStaffAdmin: mocks.requireStaffAdmin }));
vi.mock("@/lib/auth/request", () => ({ requireSameOrigin: mocks.requireSameOrigin }));
vi.mock("@codefox/shared/updates/registry-check.ts", () => ({ sidecarCheck: mocks.sidecarCheck }));
vi.mock("@codefox/shared/updates/updater-client.ts", async (original) => ({
  ...(await original<typeof import("@codefox/shared/updates/updater-client.ts")>()),
  updaterConfigured: mocks.updaterConfigured,
  updaterStatus: mocks.updaterStatus,
  requestUpdate: mocks.requestUpdate,
}));

const { AppError } = await import("@/lib/errors");
const { GET, POST } = await import("@/app/api/settings/updates/route");
const { UPDATER } = await import("@/lib/updater");

const TAG_A = "a".repeat(40);
const TAG_B = "b".repeat(40);
const URL_ = "http://app.test/api/settings/updates";
const get = () => GET(new Request(URL_));
const post = (body: unknown) => POST(new Request(URL_, { method: "POST", body: JSON.stringify(body) }));

const unauthenticated = () => new AppError("auth.unauthenticated", 401, "Authentication is required.");
const forbidden = () => new AppError("auth.forbidden", 403, "Only managers can change staff.");

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.requireStaffAdmin.mockResolvedValue({ id: "u_1", role: "admin" });
  mocks.updaterConfigured.mockReturnValue(false);
});

describe("the sidecar this route talks to", () => {
  it("is the updater service of docker-compose.deploy.yml", () => {
    expect(UPDATER).toEqual({ appId: "communications-updater" });
  });
});

describe("GET /api/settings/updates", () => {
  it("is 401 without a session", async () => {
    mocks.requireStaffAdmin.mockRejectedValue(unauthenticated());
    expect((await get()).status).toBe(401);
    expect(mocks.sidecarCheck).not.toHaveBeenCalled();
  });

  it("is 403 for a member", async () => {
    mocks.requireStaffAdmin.mockRejectedValue(forbidden());
    expect((await get()).status).toBe(403);
    expect(mocks.sidecarCheck).not.toHaveBeenCalled();
  });

  it("answers the suite's status unwrapped, and never polls a sidecar that is not paired", async () => {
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

  it("reports the journal when paired, and keeps the check when the sidecar is down", async () => {
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.updaterStatus.mockResolvedValue(null);
    const body = await (await get()).json();
    expect(body.check.state).toBe("available");
    expect(body.updater).toEqual({ configured: true, journal: null });
    expect(mocks.updaterStatus).toHaveBeenCalledWith(UPDATER);
  });
});

describe("POST /api/settings/updates", () => {
  it("is 401 without a session, 403 for a member, and acts on neither", async () => {
    mocks.requireStaffAdmin.mockRejectedValueOnce(unauthenticated());
    expect((await post({ tag: TAG_B })).status).toBe(401);
    mocks.requireStaffAdmin.mockRejectedValueOnce(forbidden());
    expect((await post({ tag: TAG_B })).status).toBe(403);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("refuses a foreign origin before anything else", async () => {
    mocks.requireSameOrigin.mockImplementation(() => {
      throw new AppError("request.invalid_origin", 403, "Request origin is not allowed.");
    });
    expect((await post({ tag: TAG_B })).status).toBe(403);
    expect(mocks.requireStaffAdmin).not.toHaveBeenCalled();
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("is 409 while no sidecar is paired", async () => {
    const res = await post({ tag: TAG_B });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("One-click update is not enabled on this install.");
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("is 400 for a tag that is not a commit", async () => {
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
