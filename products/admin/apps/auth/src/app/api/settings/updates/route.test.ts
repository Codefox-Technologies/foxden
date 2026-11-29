import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Updates endpoint at its HTTP boundary: who may ask, and that POST validates before it acts. */

const mocks = vi.hoisted(() => ({
  getCurrentAdmin: vi.fn(),
  sidecarCheck: vi.fn(),
  updaterConfigured: vi.fn(),
  updaterStatus: vi.fn(),
  requestUpdate: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({ getCurrentAdmin: mocks.getCurrentAdmin }));
vi.mock("@codefox/shared/updates/registry-check.ts", () => ({ sidecarCheck: mocks.sidecarCheck }));
vi.mock("@codefox/shared/updates/updater-client.ts", async (orig) => ({
  ...(await orig<typeof import("@codefox/shared/updates/updater-client.ts")>()),
  updaterConfigured: mocks.updaterConfigured,
  updaterStatus: mocks.updaterStatus,
  requestUpdate: mocks.requestUpdate,
}));
// The playground's demo door: off, unless a test turns it on.
const demo = vi.hoisted(() => ({ door: undefined as string | undefined }));
vi.mock("@/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/env")>()),
  env: () => ({ ADMIN_DEMO_SIGNIN_EMAIL: demo.door, ADMIN_PLAYGROUND: "on" }),
}));

const { GET, POST } = await import("./route");

const owner = { role: "owner" };
const member = { role: "member" };
const TAG_A = "a".repeat(40);
const TAG_B = "b".repeat(40);

const post = (body: unknown) =>
  POST(new Request("http://admin.test/api/settings/updates", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.updaterConfigured.mockReturnValue(false);
  demo.door = undefined;
});

describe("GET /api/settings/updates", () => {
  it("401 without a session", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it("403 for a member", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(member);
    expect((await GET()).status).toBe(403);
  });

  it("200 for an owner, read-only (no auto switch) with the sidecar unconfigured", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(owner);
    mocks.sidecarCheck.mockResolvedValue({ state: "none", running: TAG_A });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.check).toEqual({ state: "none", running: TAG_A });
    expect(body.updater).toEqual({ configured: false, journal: null });
    expect(body.autoEditable).toBe(false);
    expect(mocks.updaterStatus).not.toHaveBeenCalled();
  });

  it("reads the sidecar's loop as the automatic-updates answer", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(owner);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "current", running: TAG_A, latest: TAG_A, checkedAt: "t" });
    mocks.updaterStatus.mockResolvedValue({ state: "idle", auto: { on: true } });
    const body = await (await GET()).json();
    expect(body.autoUpdate).toBe(true);
    expect(body.autoEditable).toBe(false);
  });
});

describe("POST /api/settings/updates", () => {
  it("401 and 403 never reach the sidecar", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(null);
    expect((await post({ tag: TAG_A })).status).toBe(401);
    mocks.getCurrentAdmin.mockResolvedValue(member);
    expect((await post({ tag: TAG_A })).status).toBe(403);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("409 when one-click update is not enabled", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(owner);
    expect((await post({ tag: TAG_A })).status).toBe(409);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("refuses a tag that is not the current offer", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(owner);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    expect((await post({ tag: TAG_A })).status).toBe(409);
    expect((await post({ tag: "nope" })).status).toBe(400);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("202 and asks the sidecar for the offered tag", async () => {
    mocks.getCurrentAdmin.mockResolvedValue(owner);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.requestUpdate.mockResolvedValue({ ok: true });
    expect((await post({ tag: TAG_B })).status).toBe(202);
    expect(mocks.requestUpdate).toHaveBeenCalledWith({ appId: "admin-updater" }, TAG_B);
  });

  it("403 for the playground's demo visitor, an Owner by the seed who may never ask for an update", async () => {
    demo.door = "demo@example.com";
    mocks.getCurrentAdmin.mockResolvedValue({ ...owner, email: "Demo@Example.com" });
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.sidecarCheck.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    expect((await post({ tag: TAG_B })).status).toBe(403);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });
});
