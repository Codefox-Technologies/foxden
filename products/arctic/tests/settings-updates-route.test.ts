import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The one-click update endpoint at its HTTP boundary.
 *
 * GET hands out two independent halves (registry check, sidecar journal) and
 * neither may hide behind the other. POST drives a privileged sidecar action,
 * so what matters is that it validates fully before acting: not configured,
 * a malformed tag, and a tag that isn't the server's own current offer must
 * all refuse without ever reaching requestUpdate().
 */

const mocks = vi.hoisted(() => ({
  getSessionCtx: vi.fn(),
  checkForUpdate: vi.fn(),
  updaterConfigured: vi.fn(),
  updaterStatus: vi.fn(),
  requestUpdate: vi.fn(),
  autoUpdateEnabled: vi.fn(),
  setAutoUpdate: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/updates", () => ({ checkForUpdate: mocks.checkForUpdate }));
vi.mock("@/lib/auto-update", () => ({
  autoUpdateEnabled: mocks.autoUpdateEnabled,
  setAutoUpdate: mocks.setAutoUpdate,
}));
vi.mock("@/lib/updater-client", () => ({
  updaterConfigured: mocks.updaterConfigured,
  updaterStatus: mocks.updaterStatus,
  requestUpdate: mocks.requestUpdate,
}));

const { GET, POST, PATCH } = await import("@/app/api/settings/updates/route");

const admin = { userId: "u_1", orgId: "org_a", role: "admin" as const, email: "boss@a.test" };
const member = { userId: "u_2", orgId: "org_a", role: "member" as const, email: "dev@a.test" };

const TAG_A = "a".repeat(40);
const TAG_B = "b".repeat(40);

const post = (body: unknown) =>
  POST(
    new Request("http://app.test/api/settings/updates", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

const postRaw = (body: string) =>
  POST(new Request("http://app.test/api/settings/updates", { method: "POST", body }));

beforeEach(() => {
  mocks.getSessionCtx.mockReset();
  mocks.checkForUpdate.mockReset();
  mocks.updaterConfigured.mockReset().mockReturnValue(false);
  mocks.updaterStatus.mockReset();
  mocks.requestUpdate.mockReset();
  mocks.autoUpdateEnabled.mockReset().mockReturnValue(false);
  mocks.setAutoUpdate.mockReset();
});

describe("GET /api/settings/updates", () => {
  it("refuses a caller with no session", async () => {
    mocks.getSessionCtx.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it("refuses a member", async () => {
    mocks.getSessionCtx.mockResolvedValue(member);
    expect((await GET()).status).toBe(403);
  });

  it("reports both halves when the updater is not configured — journal is null, and the sidecar is never polled", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.checkForUpdate.mockResolvedValue({ state: "current", running: TAG_A, latest: TAG_A, checkedAt: "t" });
    mocks.updaterConfigured.mockReturnValue(false);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.check).toEqual({ state: "current", running: TAG_A, latest: TAG_A, checkedAt: "t" });
    expect(body.updater).toEqual({ configured: false, journal: null });
    expect(mocks.updaterStatus).not.toHaveBeenCalled();
  });

  it("still returns the check when the sidecar is configured but down (updaterStatus -> null)", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.checkForUpdate.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.updaterStatus.mockResolvedValue(null);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.check.state).toBe("available");
    expect(body.updater).toEqual({ configured: true, journal: null });
  });
});

describe("POST /api/settings/updates", () => {
  it("refuses a caller with no session", async () => {
    mocks.getSessionCtx.mockResolvedValue(null);
    expect((await post({ tag: TAG_A })).status).toBe(401);
  });

  it("refuses a member", async () => {
    mocks.getSessionCtx.mockResolvedValue(member);
    expect((await post({ tag: TAG_A })).status).toBe(403);
  });

  it("400s on malformed JSON with the validation sentence", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    const res = await postRaw("not json");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("That is not a version this install can run.");
  });

  it("400s on a non-string tag before checking anything else", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    const res = await post({ tag: 123 });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("That is not a version this install can run.");
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("400s on a non-hex tag", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    const res = await post({ tag: "not-a-sha" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("That is not a version this install can run.");
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("409s when the updater is not configured, before requestUpdate is ever called", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(false);
    const res = await post({ tag: TAG_A });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("One-click update is not enabled on this install.");
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
    expect(mocks.checkForUpdate).not.toHaveBeenCalled();
  });

  it("409s when the posted tag is not the latest", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.checkForUpdate.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    const res = await post({ tag: "c".repeat(40) });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(
      "That version is no longer the current release; reload the page and try again.",
    );
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("409s when the check reports the install is already current", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.checkForUpdate.mockResolvedValue({ state: "current", running: TAG_A, latest: TAG_A, checkedAt: "t" });
    const res = await post({ tag: TAG_A });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(
      "That version is no longer the current release; reload the page and try again.",
    );
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("calls requestUpdate exactly once with the tag and returns 202 on success", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.checkForUpdate.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.requestUpdate.mockResolvedValue({ ok: true });

    const res = await post({ tag: TAG_B });
    expect(res.status).toBe(202);
    expect((await res.json()).ok).toBe(true);
    expect(mocks.requestUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.requestUpdate).toHaveBeenCalledWith(TAG_B);
  });

  it("passes the sidecar's own error sentence through unchanged as 502", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    mocks.checkForUpdate.mockResolvedValue({ state: "available", running: TAG_A, latest: TAG_B, checkedAt: "t" });
    mocks.requestUpdate.mockResolvedValue({ ok: false, error: "An update is already running." });

    const res = await post({ tag: TAG_B });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("An update is already running.");
  });
});

describe("PATCH /api/settings/updates", () => {
  const patch = (body: unknown) =>
    PATCH(new Request("http://app.test/api/settings/updates", { method: "PATCH", body: JSON.stringify(body) }));

  it("refuses a member", async () => {
    mocks.getSessionCtx.mockResolvedValue(member);
    expect((await patch({ autoUpdate: true })).status).toBe(403);
    expect(mocks.setAutoUpdate).not.toHaveBeenCalled();
  });

  it("400s on a non-boolean", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({ autoUpdate: "yes" })).status).toBe(400);
  });

  it("409s turning it on without the sidecar, but always allows turning it off", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({ autoUpdate: true })).status).toBe(409);
    expect(mocks.setAutoUpdate).not.toHaveBeenCalled();
    expect((await patch({ autoUpdate: false })).status).toBe(200);
    expect(mocks.setAutoUpdate).toHaveBeenCalledWith(false);
  });

  it("saves true when the sidecar is configured", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    mocks.updaterConfigured.mockReturnValue(true);
    expect((await patch({ autoUpdate: true })).status).toBe(200);
    expect(mocks.setAutoUpdate).toHaveBeenCalledWith(true);
  });
});
