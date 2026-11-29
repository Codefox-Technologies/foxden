import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUITE_RESTART_QUERY, SUITE_UPDATE_PATH, suiteUpdateHeaders } from "@codefox/shared/updates/suite-update.ts";

/**
 * Admin's Updates page reaches Arctic through the suite's one signed route. Held here: no feed pair, no route; a
 * signed read answers with Arctic's own update reading (including its in-app automatic-updates switch); an update
 * and a restart go to Arctic's own sidecar client, and the proxy lets the route through to answer JSON.
 */

const mocks = vi.hoisted(() => ({
  checkForUpdate: vi.fn(),
  updaterConfigured: vi.fn(),
  updaterStatus: vi.fn(),
  requestUpdate: vi.fn(),
  requestRestart: vi.fn(),
  autoUpdateEnabled: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next-auth", () => ({ default: () => ({ auth: () => undefined }) }));
vi.mock("@/auth.config", () => ({ default: {} }));
vi.mock("@/lib/updates", () => ({ checkForUpdate: mocks.checkForUpdate }));
vi.mock("@/lib/auto-update", () => ({ autoUpdateEnabled: mocks.autoUpdateEnabled }));
vi.mock("@/lib/updater-client", () => ({
  updaterConfigured: mocks.updaterConfigured,
  updaterStatus: mocks.updaterStatus,
  requestUpdate: mocks.requestUpdate,
  requestRestart: mocks.requestRestart,
}));

const { GET, POST } = await import("@/app/api/admin/update/route");
const { config } = await import("@/proxy");

const SECRET = "feed-secret-of-at-least-32-characters-x";
const LATEST = "0123456789abcdef0123456789abcdef01234567";
const RUNNING = "fedcba9876543210fedcba9876543210fedcba98";

const signed = (method: "GET" | "POST", query = "") =>
  new Request(`https://arctic.test${SUITE_UPDATE_PATH}${query}`, { method, headers: suiteUpdateHeaders(method, SECRET, Date.now(), query) });

const saved = { GIT_SHA: process.env.GIT_SHA, CODEFOX_AUTH_ORIGIN: process.env.CODEFOX_AUTH_ORIGIN, CODEFOX_AUTH_FEED_SECRET: process.env.CODEFOX_AUTH_FEED_SECRET };

beforeEach(() => {
  process.env.GIT_SHA = RUNNING;
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.test.invalid";
  process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
  mocks.checkForUpdate.mockReset().mockResolvedValue({ state: "available", running: RUNNING, latest: LATEST, checkedAt: "2026-11-26T00:00:00Z" });
  mocks.updaterConfigured.mockReset().mockReturnValue(true);
  mocks.updaterStatus.mockReset().mockResolvedValue(null);
  mocks.requestUpdate.mockReset().mockResolvedValue({ ok: true });
  mocks.requestRestart.mockReset().mockResolvedValue({ ok: true });
  mocks.autoUpdateEnabled.mockReset().mockReturnValue(true);
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("GET and POST /api/admin/update", () => {
  it("has no route while Arctic is not paired with Admin", async () => {
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    expect((await GET(signed("GET"))).status).toBe(404);
  });

  it("refuses an unsigned call", async () => {
    const res = await GET(new Request(`https://arctic.test${SUITE_UPDATE_PATH}`));
    expect(res.status).toBe(401);
  });

  it("answers a signed read with the update reading and Arctic's own switch", async () => {
    const res = await GET(signed("GET"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.check).toMatchObject({ state: "available", latest: LATEST });
    expect(body.autoUpdate).toBe(true);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("asks Arctic's sidecar for the newest published build, never a caller's tag", async () => {
    const res = await POST(signed("POST"));
    expect(res.status).toBeLessThan(300);
    expect(mocks.requestUpdate).toHaveBeenCalledWith(LATEST);
  });

  it("restarts the running build through the same sidecar", async () => {
    const res = await POST(signed("POST", SUITE_RESTART_QUERY));
    expect(res.status).toBeLessThan(300);
    expect(mocks.requestRestart).toHaveBeenCalledWith(RUNNING);
    expect(mocks.requestUpdate).not.toHaveBeenCalled();
  });

  it("does not replay an update's signature as a restart", async () => {
    const req = new Request(`https://arctic.test${SUITE_UPDATE_PATH}${SUITE_RESTART_QUERY}`, { method: "POST", headers: suiteUpdateHeaders("POST", SECRET) });
    expect((await POST(req)).status).toBe(401);
    expect(mocks.requestRestart).not.toHaveBeenCalled();
  });
});

describe("middleware", () => {
  it("lets the signed route through without a session redirect, and nothing else under api/admin", () => {
    const [matcher] = config.matcher;
    const matched = (path: string) => new RegExp(`^${matcher}$`).test(path);
    expect(matched(SUITE_UPDATE_PATH)).toBe(false);
    expect(matched("/api/admin/other")).toBe(true);
  });
});
