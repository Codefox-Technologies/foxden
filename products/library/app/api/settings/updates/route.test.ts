import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings > Updates at its HTTP boundary. The answers are the suite's (`packages/shared/src/updates/status.ts`,
 * tested there); what is Library's is who may ask: no session is 401, a member 403, and a POST from a foreign
 * origin 403 before anything else. The sidecar client is mocked, so nothing here reaches a network.
 */

const mocks = vi.hoisted(() => ({
  routeUser: vi.fn(),
  isSameOrigin: vi.fn(),
  sidecarCheck: vi.fn(),
  updaterConfigured: vi.fn(),
  updaterStatus: vi.fn(),
  requestUpdate: vi.fn(),
}));

vi.mock("@/lib/auth/require", () => ({ routeUser: mocks.routeUser }));
vi.mock("@/lib/auth/request-guard", () => ({ isSameOrigin: mocks.isSameOrigin }));
vi.mock("@codefox/shared/updates/registry-check.ts", () => ({ sidecarCheck: mocks.sidecarCheck }));
vi.mock("@codefox/shared/updates/updater-client.ts", async (original) => ({
  ...(await original<typeof import("@codefox/shared/updates/updater-client.ts")>()),
  updaterConfigured: mocks.updaterConfigured,
  updaterStatus: mocks.updaterStatus,
  requestUpdate: mocks.requestUpdate,
}));

const { GET, POST } = await import("./route");
const { UPDATER } = await import("@/lib/updater");

const admin = { id: "u_1", role: "admin" };
const member = { id: "u_2", role: "member" };
const TAG_A = "a".repeat(40);
const TAG_B = "b".repeat(40);
const post = (body: unknown) => POST(new Request("http://app.test/api/settings/updates", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.isSameOrigin.mockReturnValue(true);
  mocks.updaterConfigured.mockReturnValue(false);
});

describe("the sidecar this route talks to", () => {
  it("is the updater service of docker-compose.deploy.yml", () => {
    expect(UPDATER).toEqual({ appId: "library-updater" });
  });
});

describe("GET /api/settings/updates", () => {
  it("is 401 without a session and 403 for a member, and asks the sidecar nothing", async () => {
    mocks.routeUser.mockResolvedValueOnce(null);
    expect((await GET()).status).toBe(401);
    mocks.routeUser.mockResolvedValueOnce(member);
    expect((await GET()).status).toBe(403);
    expect(mocks.sidecarCheck).not.toHaveBeenCalled();
  });

  it("answers the suite's status unwrapped, and never polls a sidecar that is not paired", async () => {
    mocks.routeUser.mockResolvedValue(admin);
    mocks.sidecarCheck.mockResolvedValue({ state: "none", running: TAG_A });
    const res = await GET();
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
    mocks.routeUser.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.updaterStatus.mockResolvedValue(null);
    const body = await (await GET()).json();
    expect(body.check.state).toBe("available");
    expect(body.updater).toEqual({ configured: true, journal: null });
    expect(mocks.updaterStatus).toHaveBeenCalledWith(UPDATER);
  });
});

describe("POST /api/settings/updates", () => {
  it("refuses a foreign origin before reading the session", async () => {
    mocks.isSameOrigin.mockReturnValue(false);
    expect((await post({ tag: TAG_B })).status).toBe(403);
    expect(mocks.routeUser).not.toHaveBeenCalled();
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("is 401 without a session and 403 for a member, and acts on neither", async () => {
    mocks.routeUser.mockResolvedValueOnce(null);
    expect((await post({ tag: TAG_B })).status).toBe(401);
    mocks.routeUser.mockResolvedValueOnce(member);
    expect((await post({ tag: TAG_B })).status).toBe(403);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("is 409 while no sidecar is paired and 400 for a tag that is not a commit", async () => {
    mocks.routeUser.mockResolvedValue(admin);
    const unpaired = await post({ tag: TAG_B });
    expect(unpaired.status).toBe(409);
    expect((await unpaired.json()).error).toBe("One-click update is not enabled on this install.");
    mocks.updaterConfigured.mockReturnValue(true);
    expect((await post({ tag: "latest" })).status).toBe(400);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("is 409 when the tag is not the release the check offers", async () => {
    mocks.routeUser.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    expect((await post({ tag: "c".repeat(40) })).status).toBe(409);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("asks the sidecar once for the offered tag and answers 202", async () => {
    mocks.routeUser.mockResolvedValue(admin);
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
    mocks.routeUser.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.requestUpdate.mockResolvedValue({ ok: false, error: "An update is already running." });
    const res = await post({ tag: TAG_B });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("An update is already running.");
  });
});
